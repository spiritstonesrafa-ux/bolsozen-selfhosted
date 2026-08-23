import { describe, expect, it } from "vitest";
import { isPasswordRecoveryHash } from "./auth-recovery";

describe("isPasswordRecoveryCallback", () => {
  it("recognizes Supabase recovery hashes", () => {
    expect(isPasswordRecoveryHash("#access_token=token&type=recovery")).toBe(true);
  });

  it("does not classify normal auth callbacks as recovery", () => {
    expect(isPasswordRecoveryHash("#access_token=token&type=signup")).toBe(false);
  });
});
