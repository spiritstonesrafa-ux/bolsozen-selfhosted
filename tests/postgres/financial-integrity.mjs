import pg from "pg";
import fs from "node:fs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
// Use only an isolated local PostgreSQL cluster. No Supabase credentials.
const port = Number(process.env.BOLSOZEN_TEST_PG_PORT);
assert(
  Number.isInteger(port) && port > 0 && port <= 65535,
  "Set the disposable local cluster port",
);
const connect = async (database) => {
  const client = new pg.Client({ host: "127.0.0.1", port, user: "postgres", database });
  await client.connect();
  return client;
};
const database = "bolsozen_test_" + randomUUID().replaceAll("-", "");
const admin = await connect("postgres");
try {
  await admin.query("create database " + database);
  for (const role of ["authenticated", "anon", "service_role"]) {
    if (!(await admin.query("select from pg_roles where rolname=$1", [role])).rowCount)
      await admin.query("create role " + role);
  }
} finally {
  await admin.end();
}
const c = await connect(database),
  d = await connect(database);
try {
  await c.query(`create schema auth;
create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}');
create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
grant usage on schema auth to authenticated, anon, service_role; create schema extensions;`);
  for (const file of fs.readdirSync("supabase/migrations").sort()) {
    if (!file.endsWith(".sql") || file.startsWith("2026081514") || file.startsWith("2026081515"))
      continue;
    await c.query(fs.readFileSync("supabase/migrations/" + file, "utf8"));
  }
  const u = randomUUID(),
    v = randomUUID(),
    k = randomUUID(),
    g = randomUUID();
  const one = async (sql, p = []) => (await c.query(sql, p)).rows[0];
  await c.query(
    "insert into auth.users(id,email) values($1,'test@example.invalid'),($2,'test2@example.invalid')",
    [u, v],
  );
  await c.query(
    "insert into credit_cards(id,user_id,name,closing_day,due_day) values($1,$2,'A',25,31)",
    [k, u],
  );
  await c.query("insert into goals(id,user_id,title,target_amount) values($1,$2,'teste',100)", [
    g,
    u,
  ]);
  await c.query(
    "insert into card_settlements(user_id,card_id,billing_due_date,amount,paid_at) values($1,$2,'2026-12-31',40,'2027-01-01 01:30Z'),($1,$2,'2027-02-28',1,'2027-01-01 03:00Z')",
    [u, k],
  );
  for (const db of [c, d])
    await db.query("set role authenticated; set request.jwt.claim.sub='" + u + "'");
  let failures = 0;
  async function check(name, fn) {
    try {
      await fn();
      console.log("PASS", name);
    } catch (e) {
      console.log("FAIL", name, e.message);
      failures++;
    }
  }
  const history = async (offset = 0, term = "", category = "Outros") =>
    (
      await one(
        "select financial_history_page('2026-12-01','2027-01-01',$1,'all',$2,$3) as value",
        [term, category, offset],
      )
    ).value;
  await check("04 totals and ties", async () => {
    for (const n of [199, 200, 201, 1201]) {
      await c.query(
        "insert into transactions(user_id,kind,amount,description,occurred_at) select $1,'expense',1,case when i=1 and $2::int=199 then 'único' else 'TV' end,'2026-12-31' from generate_series(1,$2::int)i",
        [u, n - (n === 199 ? 0 : n === 1201 ? 201 : n - 1)],
      );
      const first = await history();
      assert.equal(first.total, -n);
      assert.equal(first.count, n);
      const ids = new Set(first.items.map((r) => r.id));
      for (let i = 200; i < n; i += 200) for (const r of (await history(i)).items) ids.add(r.id);
      assert.equal(ids.size, n);
      assert.equal((await history(0, "único")).count, 1);
    }
  });
  await check("09 local payment day", async () => {
    const result = await history(0, "", "Pagamento de fatura");
    assert.equal(result.items.length, 1);
    assert.equal(result.items[0].payment_date, "2026-12-31");
    assert.equal(result.total, 0);
  });
  await c.query(
    "insert into transactions(user_id,kind,amount,occurred_at,card_id,payment_method,billing_closing_date,billing_due_date) select $1,'expense',x,d-10,$2,'credit_card',d-5,d from (values(80,date '2026-11-30'),(40,date '2026-12-31'),(90,date '2027-01-31')) as t(x,d)",
    [u, k],
  );
  await check("07 paid overdue and future", async () => {
    const invoices = (await one("select invoice_balances() as v")).v;
    assert.equal(
      invoices.reduce((s, i) => s + Math.max(0, i.gross - i.paid), 0),
      170,
    );
    assert.equal(invoices.find((i) => i.due === "2026-12-31").paid, 40);
  });
  await check("02 paid cycle", async () => {
    await assert.rejects(
      c.query(
        "update transactions set billing_closing_date='2027-01-25',billing_due_date='2027-01-31' where billing_due_date='2026-12-31'",
      ),
      /pagamento/,
    );
  });
  const adjust = async (db, delta, id) =>
    (await db.query("select adjust_goal_balance($1,$2,$3) as v", [g, delta, id])).rows[0].v;
  await check("06/08 concurrent, retry, completion, insufficient, target", async () => {
    await Promise.all([adjust(c, 10, "a"), adjust(d, 20, "b")]);
    assert.equal(Number((await one("select saved_amount from goals")).saved_amount), 30);
    assert.equal((await adjust(c, 10, "a")).replayed, true);
    assert.equal((await adjust(c, -31, "c")).status, "insufficient");
    assert.equal((await adjust(d, 60, "d")).goal.saved_amount, 90);
    assert.equal((await adjust(c, 10, "e")).goal.completed, true);
    assert.equal((await adjust(d, -1, "f")).goal.completed, false);
    await c.query("update goals set target_amount=98");
    assert.equal((await one("select completed from goals")).completed, true);
    await c.query("update goals set target_amount=120");
    assert.equal((await one("select completed from goals")).completed, false);
    await c.query("update goals set completed=true");
    assert.equal((await one("select completed from goals")).completed, true);
  });
  await check("13 unique operations, payments and commitments", async () => {
    const cid = randomUUID();
    await c.query(
      "insert into commitments(id,user_id,operation_id,commitment_type,description,amount,installment_total) values($1,$2,'chat:test','installment','TV',20,2)",
      [cid, u],
    );
    await assert.rejects(
      d.query(
        "insert into commitments(user_id,operation_id,description,amount) values($1,'chat:test','TV',20)",
        [u],
      ),
      { code: "23505" },
    );
    await c.query(
      "insert into transactions(user_id,commitment_id,kind,amount,parceled,installment_number,installment_total,installment_total_amount) values($1,$2,'expense',20,true,1,2,40)",
      [u, cid],
    );
    await c.query(
      "update transactions set payment_method='credit_card',card_id=$1,billing_closing_date='2027-01-25',billing_due_date='2027-01-31' where commitment_id=$2",
      [k, cid],
    );
    assert.equal((await one("select card_id from commitments where id=$1", [cid])).card_id, k);
    await assert.rejects(
      c.query(
        "update transactions set billing_closing_date='2026-12-25',billing_due_date='2026-12-31' where commitment_id=$1",
        [cid],
      ),
      /pagamento/,
    );
  });
  await check("06 simultaneous withdrawals and replay", async () => {
    const results = await Promise.all([adjust(c, -80, "w1"), adjust(d, -80, "w2")]);
    assert.deepEqual(results.map((r) => r.status).sort(), ["insufficient", "ok"]);
    const retries = await Promise.all([adjust(c, 10, "retry"), adjust(d, 10, "retry")]);
    assert.equal(retries.filter((r) => r.replayed).length, 1);
    assert.equal(Number((await one("select saved_amount from goals")).saved_amount), 29);
    await assert.rejects(adjust(c, 50, "retry"), /reutilizada/);
  });
  const apply = async (db, command) =>
    (await db.query("select apply_commitment_event($1::jsonb) v", [command])).rows[0].v;
  const buy = {
    purchase: {
      operation_id: "test:A",
      commitment_type: "installment",
      transaction_kind: "expense",
      description: "TV teste",
      category: "Outros",
      amount: 33.33,
      frequency: "monthly",
      due_day: 22,
      installment_total: 3,
      installment_current: 1,
      installment_total_amount: 100,
      first_charge_at: "2024-11-22",
      next_charge_at: "2024-11-22",
      auto_generate: true,
      payment_method: "pix",
      card_id: null,
    },
    transaction: { amount: 33.33, period_key: "p1", occurred_at: "2024-11-22" },
    advance: { next_charge_at: "2024-12-22" },
  };
  await check("A5 simultaneous purchases, conflicting keys and confirmation", async () => {
    const twin = { ...buy, purchase: { ...buy.purchase, operation_id: "test:B" } };
    const results = await Promise.allSettled([apply(c, buy), apply(d, twin)]);
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
    assert.match(
      results.find((r) => r.status === "rejected").reason.message,
      /confirmo nova compra/,
    );
    const [original, other] = results[0].status === "fulfilled" ? [buy, twin] : [twin, buy];
    const prev = await apply(d, original);
    assert(prev.replayed && prev.tx);
    await assert.rejects(
      apply(c, { ...original, purchase: { ...original.purchase, description: "Sofá" } }),
      /reutilizada/,
    );
    const next = await apply(c, { ...other, confirmed: true });
    assert.notEqual(next.id, prev.id);
    assert.equal(
      (await one("select count(*) n from transactions where description='TV teste'")).n,
      "2",
    );
  });
  await check("A5 failure during first charge rolls back purchase", async () => {
    const cmd = {
      ...buy,
      purchase: { ...buy.purchase, operation_id: "test:aborted", description: "Monitor" },
    };
    await assert.rejects(
      apply(c, { ...cmd, transaction: { ...buy.transaction, amount: -1 } }),
      /divergente/,
    );
    assert.equal(
      (await one("select count(*) n from commitments where operation_id='test:aborted'")).n,
      "0",
    );
    assert.equal((await apply(d, cmd)).replayed, false);
  });
  await check("A3 simultaneous payment and replay cannot advance p3", async () => {
    const { id } = await apply(c, buy);
    const expected = { id, next_charge_at: "2024-12-22", installment_current: 2 };
    const payment = {
      expected,
      transaction: { period_key: "p2", occurred_at: expected.next_charge_at, amount: 33.33 },
      advance: { next_charge_at: "2025-01-22" },
    };
    const receipts = await Promise.all([apply(c, payment), apply(d, payment)]);
    assert.equal(receipts.filter((r) => r.replayed).length, 1);
    assert.equal(receipts[0].tx, receipts[1].tx);
    assert.equal((await apply(c, payment)).replayed, true);
    assert.equal(
      (await one("select count(*) n from transactions where commitment_id=$1", [id])).n,
      "2",
    );
    assert.equal(
      (await one("select installment_current from commitments where id=$1", [id]))
        .installment_current,
      3,
    );
    await c.query("update commitments set active=false where id=$1", [id]);
    await assert.rejects(
      apply(c, {
        expected: { id, installment_current: 3, next_charge_at: "2025-01-22" },
        transaction: { period_key: "p3", occurred_at: "2025-01-22", amount: 33.34 },
      }),
      /inativo/,
    );
  });
  await check("A9 skip pre-activation cash periods, charge December once", async () => {
    await c.query(
      "insert into cash_balance_settings(user_id,opening_balance,activated_at) values($1,1000,'2026-12-15 03:00Z')",
      [u],
    );
    const { id } = await one(
      "insert into commitments(user_id,description,amount,next_charge_at,frequency,due_day,payment_method) values($1,'Internet',60,'2026-11-19','monthly',19,'pix') returning id",
      [u],
    );
    await apply(c, {
      expected: { id, next_charge_at: "2026-11-19" },
      skipOld: true,
      advance: { next_charge_at: "2026-12-19" },
    });
    const event = {
      expected: { id, next_charge_at: "2026-12-19" },
      transaction: { period_key: "2026-12", occurred_at: "2026-12-19", amount: 60 },
      advance: { next_charge_at: "2027-01-19" },
    };
    await apply(d, event);
    await apply(c, event);
    const row = await one(
      "select sum(amount) amount,min(occurred_at)::text first_day from transactions where commitment_id=$1",
      [id],
    );
    assert.equal(Number(row.amount), 60);
    assert.equal(row.first_day, "2026-12-19");
  });
  await check("M2/M3 revision catches updates, rollback, delete and user isolation", async () => {
    const version = async () => (await one("select finance_revision() v")).v;
    const start = await version();
    await d.query("begin");
    await d.query("update transactions set amount=2 where description='TV'");
    assert.equal(await version(), start);
    await d.query("rollback");
    assert.equal(await version(), start);
    await d.query("update transactions set amount=amount+1 where description='Internet'");
    const after = await version();
    assert.notEqual(after, start);
    await d.query("delete from transactions where description='Internet'");
    const end = await version();
    assert.notEqual(end, after);
    await d.query("set request.jwt.claim.sub='" + v + "'");
    await d.query("insert into goals(user_id,title,target_amount) values($1,'Outra',20)", [v]);
    assert.equal(await version(), end);
    await d.query("set request.jwt.claim.sub='" + u + "'");
  });
  await check("M4 low value split and mismatched charge rollback", async () => {
    const purchase = {
      ...buy.purchase,
      operation_id: "low",
      description: "Cabo",
      amount: 0.06,
      installment_total_amount: 1,
      installment_total: 18,
      installment_current: 18,
      next_charge_at: "2026-12-22",
    };
    const transaction = {
      ...buy.transaction,
      amount: 0.05,
      period_key: "p18",
      occurred_at: purchase.next_charge_at,
    };
    await assert.rejects(
      apply(c, { purchase, transaction: { ...transaction, amount: 0.06 } }),
      /divergente/,
    );
    const result = await apply(c, { purchase, transaction });
    assert.equal(
      (await one("select amount from transactions where id=$1", [result.tx])).amount,
      "0.05",
    );
    assert.equal(
      (await one("select active from commitments where id=$1", [result.id])).active,
      false,
    );
  });
  const chatTx = {
    kind: "expense",
    amount: 42,
    category: "Alimentação",
    description: "Almoço",
    occurred_at: "2026-12-24",
    payment_method: "cash",
  };
  const createChat = async (db, key, input = chatTx) =>
    (await db.query("select create_chat_transaction($1,$2) id", [key, input])).rows[0].id;
  await check(
    "Chat: simultaneous retries, conflicting payload, independent IDs and deleted receipts",
    async () => {
      const [a, b] = await Promise.all([createChat(c, "chat:A"), createChat(d, "chat:A")]);
      assert.equal(a, b);
      assert.equal(await createChat(c, "chat:A"), a);
      assert.equal(
        (await one("select count(*)::int n from transactions where description='Almoço'")).n,
        1,
      );
      await assert.rejects(createChat(c, "chat:A", { ...chatTx, amount: 43 }), /outros dados/);
      assert.notEqual(await createChat(d, "chat:B"), a);
      await c.query("delete from transactions where id=$1", [a]);
      await assert.rejects(createChat(d, "chat:A"), /excluído/);
      await d.query("set request.jwt.claim.sub='" + v + "'");
      try {
        assert.notEqual(await createChat(d, "chat:A"), a);
      } finally {
        await d.query("set request.jwt.claim.sub='" + u + "'");
      }
    },
  );
  await check("Manual form retries keep one row even after losing the response", async () => {
    const op = "manual:" + randomUUID();
    const input = { ...chatTx, description: "Compra manual", amount: 50 };
    const first = await createChat(c, op, input);
    const retries = await Promise.all([createChat(c, op, input), createChat(d, op, input)]);
    assert.deepEqual(retries, [first, first]);
    assert.equal(
      (await one("select count(*)::int n from transactions where description='Compra manual'")).n,
      1,
    );
    await assert.rejects(createChat(d, op, { ...input, amount: 55 }), /outros dados/);
    assert.notEqual(await createChat(c, "manual:" + randomUUID(), input), first);
  });
  await check("Chat: stale deletion cannot remove a changed transaction", async () => {
    const id = await createChat(c, "chat:C");
    const before = await one("select row_version from transactions where id=$1", [id]);
    await d.query("update transactions set amount=35 where id=$1", [id]);
    const remove = (version) =>
      c.query("delete from transactions where id=$1 and row_version=$2", [id, version]);
    assert.equal((await remove(before.row_version)).rowCount, 0);
    const after = await one("select row_version from transactions where id=$1", [id]);
    assert.equal((await remove(after.row_version)).rowCount, 1);
    assert.equal((await remove(after.row_version)).rowCount, 0);
  });
  await check("O1 partial and remaining invoice payments", async () => {
    const pay = async (mode, amount, key, expected = null) =>
      one("select record_card_invoice_payment($1,'2027-01-31',$2,$3,$4,$5) v", [
        k,
        mode,
        amount,
        key,
        expected,
      ]);
    const key = randomUUID();
    await pay("SPECIFIC_AMOUNT", 10, key);
    await pay("SPECIFIC_AMOUNT", 10, key);
    assert.equal(
      Number(
        (
          await one(
            "select sum(amount) s from card_settlements where billing_due_date='2027-01-31'",
          )
        ).s,
      ),
      10,
    );
    const due = async () =>
      (await one("select invoice_balances() v")).v.find((x) => x.due === "2027-01-31");
    const balance = (await due()).gross - 10;
    await assert.rejects(pay("REMAINING", null, key, balance), /idempotência/);
    await assert.rejects(pay("SPECIFIC_AMOUNT", 11, key), /idempotência/);
    await assert.rejects(pay("REMAINING", null, randomUUID()), /inválida/);
    await d.query(
      "insert into transactions(user_id,kind,amount,occurred_at,card_id,payment_method,billing_closing_date,billing_due_date) values($1,'expense',50,'2027-01-05',$2,'credit_card','2027-01-25','2027-01-31')",
      [u, k],
    );
    await assert.rejects(pay("REMAINING", null, randomUUID(), balance), /saldo restante mudou/);
    assert.equal((await due()).paid, 10);
    await pay("SPECIFIC_AMOUNT", 1, randomUUID());
    await assert.rejects(
      pay("REMAINING", null, randomUUID(), balance + 50),
      /saldo restante mudou/,
    );
    const finalKey = randomUUID();
    assert.equal(
      (await pay("REMAINING", null, finalKey, balance + 49)).v.acceptedAmount,
      balance + 49,
    );
    assert.equal((await pay("REMAINING", null, finalKey, balance + 49)).v.idempotentReplay, true);
    await assert.rejects(pay("REMAINING", null, finalKey, balance), /idempotência/);
    await assert.rejects(pay("SPECIFIC_AMOUNT", balance + 49, finalKey), /idempotência/);
    const target = (await one("select invoice_balances() v")).v.find((x) => x.due === "2027-01-31");
    assert.equal(target.paid, target.gross);
  });
  await check("isolation", async () => {
    await c.query("set request.jwt.claim.sub='" + v + "'");
    assert.equal((await history()).count, 0);
    assert.equal((await adjust(c, 10, "a")).status, "not_found");
    assert.deepEqual((await one("select invoice_balances() as v")).v, []);
  });
  await check("07 measure 1, 5, 20 cards with 100 transactions each", async () => {
    for (const n of [1, 5, 20]) {
      const owner = randomUUID();
      await c.query("reset role");
      await c.query("insert into auth.users(id,email) values($1,'bench@example.invalid')", [owner]);
      await c.query("set role authenticated;set request.jwt.claim.sub='" + owner + "'");
      await c.query(
        "insert into credit_cards(user_id,name,closing_day,due_day) select $1,'Cartão '||i,25,31 from generate_series(1,$2::int)i",
        [owner, n],
      );
      await c.query(
        "insert into transactions(user_id,kind,amount,occurred_at,card_id,payment_method,billing_closing_date,billing_due_date) select $1,'expense',1,'2026-12-10',id,'credit_card','2026-12-25','2026-12-31' from credit_cards cross join generate_series(1,100)",
        [owner],
      );
      const times = [];
      for (let i = 0; i < 11; i++) {
        const start = performance.now();
        const { v } = await one("select invoice_balances() as v");
        const elapsed = performance.now() - start;
        if (i > 0) times.push(elapsed);
        assert.equal(v.length, n);
        assert.equal(
          v.reduce((a, r) => a + r.gross, 0),
          n * 100,
        );
      }
      times.sort((a, b) => a - b);
      console.log(n, "cards, median ms", ((times[4] + times[5]) / 2).toFixed(2));
    }
  });
  const newAccount = async () => {
    const id = randomUUID();
    await c.query("reset role");
    await c.query("insert into auth.users(id,email) values($1,'restore@example.invalid')", [id]);
    await c.query("set role authenticated; set request.jwt.claim.sub='" + id + "'");
    return id;
  };
  await check("cash totals apply cutover, local date, card and payment once", async () => {
    const id = await newAccount();
    assert.deepEqual((await one("select cash_balance_totals() as x")).x, {
      status: "NOT_CONFIGURED",
    });
    const card = randomUUID();
    await c.query(
      "insert into credit_cards(user_id,id,name,closing_day,due_day) values($1,$2,'Teste',10,20)",
      [id, card],
    );
    await c.query(
      "insert into cash_balance_settings(user_id,opening_balance,activated_at) values($1,100,now()-interval '1 day')",
      [id],
    );
    await c.query(
      `insert into transactions(user_id,amount,kind,occurred_at,created_at)
 select $1,amount,kind,(now() at time zone 'America/Sao_Paulo')::date+days,now()-age
 from (values (99,'income',-1,interval '2 days'),(30,'income',0,interval '0 days'),(5,'expense',0,interval '0 days'),(400,'income',1,interval '0 days'),(200,'expense',1,interval '0 days')) v(amount,kind,days,age)`,
      [id],
    );
    await c.query(
      "insert into transactions(user_id,amount,kind,occurred_at,card_id,payment_method,billing_closing_date,billing_due_date) values($1,50,'expense','2026-08-01',$2,'credit_card','2026-08-10','2026-08-20')",
      [id, card],
    );
    await c.query("reset role");
    await c.query(
      "insert into card_settlements(user_id,card_id,amount,billing_due_date,paid_at) values($1,$2,7,'2026-08-20',now()),($1,$2,11,'2026-08-20',now()-interval '2 days')",
      [id, card],
    );
    await c.query("set role authenticated");
    assert.deepEqual((await one("select cash_balance_totals() as x")).x, {
      status: "READY",
      openingBalance: 100,
      transactionCashDelta: 25,
      settlementCashDelta: -7,
      balance: 118,
    });
  });
  await check(
    "restore preview, ownership, stale confirmation, rollback and idempotent merge",
    async () => {
      const owner = await newAccount(),
        card = randomUUID(),
        goal = randomUUID(),
        commitment = randomUUID(),
        tx = randomUUID();
      const stamp = "2026-09-01T14:00:00Z";
      const base = { user_id: owner, created_at: stamp, updated_at: stamp };
      const tables = {
        credit_cards: [
          { ...base, id: card, name: "A", active: true, closing_day: 10, due_day: 20 },
        ],
        goals: [
          {
            ...base,
            id: goal,
            title: "Reserva",
            target_amount: 500,
            saved_amount: 10,
            completed: true,
          },
        ],
        commitments: [
          {
            ...base,
            id: commitment,
            commitment_type: "recurring",
            transaction_kind: "expense",
            description: "TV",
            category: "Outros",
            amount: 10,
            frequency: "monthly",
            active: true,
            auto_generate: true,
            next_charge_at: "2026-10-01",
          },
        ],
        transactions: [
          {
            ...base,
            id: tx,
            kind: "expense",
            amount: 10,
            category: "Outros",
            description: "TV",
            occurred_at: "2026-09-01",
            parceled: false,
            commitment_id: commitment,
            payment_method: "credit_card",
            card_id: card,
            billing_due_date: "2026-09-20",
            billing_closing_date: "2026-09-10",
          },
        ],
        card_budgets: [
          {
            ...base,
            id: randomUUID(),
            card_id: card,
            period_start: "2026-09-01",
            limit_amount: 200,
          },
        ],
        category_budgets: [
          {
            ...base,
            id: randomUUID(),
            category: "Outros",
            period_start: "2026-09-01",
            limit_amount: 300,
          },
        ],
        card_settlements: [
          {
            ...base,
            id: randomUUID(),
            card_id: card,
            billing_due_date: "2026-09-20",
            paid_at: stamp,
            amount: 10,
          },
        ],
      };
      const backup = {
        ...tables,
        exported_at: stamp,
        version: 1,
        owner_id: owner,
        counts: Object.fromEntries(Object.keys(tables).map((k) => [k, 1])),
        profile: { display_name: "Ignorado", theme: "dark" },
        cash_balance_settings: {
          opening_balance: 100,
          activated_at: stamp,
          created_at: stamp,
          updated_at: stamp,
        },
        notification_preferences: {
          daily_reminder_enabled: false,
          daily_reminder_time: "20:00",
          timezone: "America/Sao_Paulo",
          created_at: stamp,
          updated_at: stamp,
        },
      };
      const restore = async (file, rev = null) =>
        (await one("select restore_financial_backup($1,$2) as x", [file, rev])).x;
      const preview = await restore(backup);
      assert.equal(preview.applied, false);
      assert.equal(preview.counts.transactions, 1);
      assert.equal((await one("select count(*)::int as n from transactions")).n, 0);
      await assert.rejects(restore({ ...backup, owner_id: u }));
      await assert.rejects(
        restore({ ...backup, transactions: [{ ...tables.transactions[0], user_id: u }] }),
      );
      await assert.rejects(restore({ ...backup, transactions: [] }));
      await assert.rejects(
        restore({
          ...backup,
          goals: [...tables.goals, ...tables.goals],
          counts: { ...backup.counts, goals: 2 },
        }),
      );
      await c.query("update profiles set display_name='Nome atual' where id=$1", [owner]);
      await assert.rejects(restore(backup, preview.revision));
      const bad = { ...backup, card_settlements: [{ ...tables.card_settlements[0], amount: 11 }] };
      await assert.rejects(restore(bad, (await restore(bad)).revision), /excedem/);
      assert.equal((await one("select count(*)::int as n from goals")).n, 0);
      const confirmed = (await restore(backup)).revision;
      await d.query("begin");
      try {
        await d.query("select pg_advisory_xact_lock(hashtextextended($1,0))", [
          "card-settlement-target:" + owner + ":" + card + ":2026-09-20",
        ]);
        await assert.rejects(restore(backup, confirmed), /mudaram/);
      } finally {
        await d.query("rollback");
      }
      assert.equal((await one("select count(*)::int as n from credit_cards")).n, 0);
      const ok = await restore(backup, confirmed);
      assert.equal(ok.applied, true);
      assert.equal((await one("select completed from goals where id=$1", [goal])).completed, true);
      assert.equal((await one("select display_name from profiles")).display_name, "Nome atual");
      assert.equal((await one("select commitment_id from transactions")).commitment_id, commitment);
      assert.equal((await one("select invoice_balances() as x")).x[0].paid, 10);
      await c.query("update goals set title='Atual' where id=$1", [goal]);
      const repeat = await restore(backup);
      assert.equal(repeat.added, 0);
      assert.equal((await restore(backup, repeat.revision)).added, 0);
      assert.equal((await one("select title from goals")).title, "Atual");
    },
  );
  await check("bounded cash result at 10k, 50k and 100k rows", async () => {
    const owner = await newAccount();
    await c.query(
      "insert into cash_balance_settings(user_id,opening_balance,activated_at) values($1,0,now()-interval '1 day')",
      [owner],
    );
    let prev = 0;
    for (const size of [10000, 50000, 100000]) {
      await c.query(
        "insert into transactions(user_id,kind,amount,occurred_at) select $1,'income',1,(now() at time zone 'America/Sao_Paulo')::date from generate_series(1,$2::int)",
        [owner, size - prev],
      );
      prev = size;
      const samples = [];
      for (let i = 0; i < 5; i++) {
        const start = performance.now();
        const { x } = await one("select cash_balance_totals() as x");
        samples.push(performance.now() - start);
        assert.equal(x.balance, size);
        assert(JSON.stringify(x).length < 200);
      }
      console.log(size, "rows, median ms", samples.sort((a, b) => a - b)[2].toFixed(2));
    }
  });
  process.exitCode = failures ? 1 : 0;
} finally {
  await c.end();
  await d.end();
}
