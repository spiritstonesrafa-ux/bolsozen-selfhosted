export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.15";
  };
  public: {
    Tables: {
      chat_messages: {
        Row: {
          content: Json;
          created_at: string;
          id: string;
          role: string;
          user_id: string;
        };
        Insert: {
          content: Json;
          created_at?: string;
          id?: string;
          role: string;
          user_id: string;
        };
        Update: {
          content?: Json;
          created_at?: string;
          id?: string;
          role?: string;
          user_id?: string;
        };
        Relationships: [];
      };
      commitments: {
        Row: {
          active: boolean;
          amount: number;
          auto_generate: boolean;
          category: string;
          commitment_type: string;
          created_at: string;
          description: string;
          due_day: number | null;
          first_charge_at: string | null;
          frequency: string | null;
          id: string;
          operation_id: string | null;
          installment_current: number | null;
          installment_total: number | null;
          installment_total_amount: number | null;
          last_charge_at: string | null;
          next_charge_at: string | null;
          notes: string | null;
          payment_method: string | null;
          card_id: string | null;
          transaction_kind: string;
          updated_at: string;
          user_id: string;
        };
        Insert: {
          active?: boolean;
          amount: number;
          auto_generate?: boolean;
          category?: string;
          commitment_type?: string;
          created_at?: string;
          description: string;
          due_day?: number | null;
          first_charge_at?: string | null;
          frequency?: string | null;
          id?: string;
          operation_id?: string | null;
          installment_current?: number | null;
          installment_total?: number | null;
          installment_total_amount?: number | null;
          last_charge_at?: string | null;
          next_charge_at?: string | null;
          notes?: string | null;
          payment_method?: string | null;
          card_id?: string | null;
          transaction_kind?: string;
          updated_at?: string;
          user_id: string;
        };
        Update: {
          active?: boolean;
          amount?: number;
          auto_generate?: boolean;
          category?: string;
          commitment_type?: string;
          created_at?: string;
          description?: string;
          due_day?: number | null;
          first_charge_at?: string | null;
          frequency?: string | null;
          id?: string;
          operation_id?: string | null;
          installment_current?: number | null;
          installment_total?: number | null;
          installment_total_amount?: number | null;
          last_charge_at?: string | null;
          next_charge_at?: string | null;
          notes?: string | null;
          payment_method?: string | null;
          card_id?: string | null;
          transaction_kind?: string;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [];
      };
      credit_cards: {
        Row: {
          id: string;
          user_id: string;
          name: string;
          active: boolean;
          closing_day: number | null;
          due_day: number | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          name: string;
          active?: boolean;
          closing_day?: number | null;
          due_day?: number | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          name?: string;
          active?: boolean;
          closing_day?: number | null;
          due_day?: number | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      card_budgets: {
        Row: {
          id: string;
          user_id: string;
          card_id: string;
          limit_amount: number;
          period_start: string;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          card_id: string;
          limit_amount: number;
          period_start: string;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          card_id?: string;
          limit_amount?: number;
          period_start?: string;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      card_settlements: {
        Row: {
          payment_mode: string | null;
          amount: number;
          billing_due_date: string;
          card_id: string;
          created_at: string;
          id: string;
          idempotency_key: string | null;
          paid_at: string;
          updated_at: string;
          user_id: string;
        };
        Insert: {
          amount: number;
          billing_due_date: string;
          card_id: string;
          created_at?: string;
          id?: string;
          idempotency_key?: string | null;
          paid_at?: string;
          updated_at?: string;
          user_id: string;
        };
        Update: {
          amount?: number;
          billing_due_date?: string;
          card_id?: string;
          created_at?: string;
          id?: string;
          idempotency_key?: string | null;
          paid_at?: string;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "card_settlements_card_user_fkey";
            columns: ["card_id", "user_id"];
            isOneToOne: false;
            referencedRelation: "credit_cards";
            referencedColumns: ["id", "user_id"];
          },
        ];
      };
      category_budgets: {
        Row: {
          category: string;
          created_at: string;
          id: string;
          limit_amount: number;
          period_start: string;
          updated_at: string;
          user_id: string;
        };
        Insert: {
          category: string;
          created_at?: string;
          id?: string;
          limit_amount: number;
          period_start: string;
          updated_at?: string;
          user_id: string;
        };
        Update: {
          category?: string;
          created_at?: string;
          id?: string;
          limit_amount?: number;
          period_start?: string;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [];
      };
      cash_balance_settings: {
        Row: {
          activated_at: string;
          created_at: string;
          opening_balance: number;
          updated_at: string;
          user_id: string;
        };
        Insert: {
          activated_at?: string;
          created_at?: string;
          opening_balance: number;
          updated_at?: string;
          user_id: string;
        };
        Update: {
          activated_at?: string;
          created_at?: string;
          opening_balance?: number;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [];
      };
      goals: {
        Row: {
          completed: boolean;
          created_at: string;
          id: string;
          saved_amount: number;
          target_amount: number;
          title: string;
          user_id: string;
        };
        Insert: {
          completed?: boolean;
          created_at?: string;
          id?: string;
          saved_amount?: number;
          target_amount: number;
          title: string;
          user_id: string;
        };
        Update: {
          completed?: boolean;
          created_at?: string;
          id?: string;
          saved_amount?: number;
          target_amount?: number;
          title?: string;
          user_id?: string;
        };
        Relationships: [];
      };
      notification_deliveries: {
        Row: {
          attempt_count: number;
          created_at: string;
          id: string;
          last_attempt_at: string | null;
          local_date: string;
          notification_type: string;
          sent_at: string | null;
          status: string;
          user_id: string;
        };
        Insert: {
          attempt_count?: number;
          created_at?: string;
          id?: string;
          last_attempt_at?: string | null;
          local_date: string;
          notification_type: string;
          sent_at?: string | null;
          status: string;
          user_id: string;
        };
        Update: {
          attempt_count?: number;
          created_at?: string;
          id?: string;
          last_attempt_at?: string | null;
          local_date?: string;
          notification_type?: string;
          sent_at?: string | null;
          status?: string;
          user_id?: string;
        };
        Relationships: [];
      };
      notification_preferences: {
        Row: {
          created_at: string;
          daily_reminder_enabled: boolean;
          daily_reminder_time: string | null;
          id: string;
          timezone: string | null;
          updated_at: string;
          user_id: string;
        };
        Insert: {
          created_at?: string;
          daily_reminder_enabled?: boolean;
          daily_reminder_time?: string | null;
          id?: string;
          timezone?: string | null;
          updated_at?: string;
          user_id: string;
        };
        Update: {
          created_at?: string;
          daily_reminder_enabled?: boolean;
          daily_reminder_time?: string | null;
          id?: string;
          timezone?: string | null;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [];
      };
      profiles: {
        Row: {
          created_at: string;
          display_name: string;
          id: string;
          theme: string;
          updated_at: string;
        };
        Insert: {
          created_at?: string;
          display_name?: string;
          id: string;
          theme?: string;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          display_name?: string;
          id?: string;
          theme?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      push_subscriptions: {
        Row: {
          auth: string;
          created_at: string;
          endpoint: string;
          id: string;
          last_seen_at: string | null;
          p256dh: string;
          updated_at: string;
          user_agent: string | null;
          user_id: string;
        };
        Insert: {
          auth: string;
          created_at?: string;
          endpoint: string;
          id?: string;
          last_seen_at?: string | null;
          p256dh: string;
          updated_at?: string;
          user_agent?: string | null;
          user_id: string;
        };
        Update: {
          auth?: string;
          created_at?: string;
          endpoint?: string;
          id?: string;
          last_seen_at?: string | null;
          p256dh?: string;
          updated_at?: string;
          user_agent?: string | null;
          user_id?: string;
        };
        Relationships: [];
      };
      transactions: {
        Row: {
          row_version: string;
          amount: number;
          category: string;
          commitment_id: string | null;
          created_at: string;
          description: string;
          id: string;
          installment_number: number | null;
          installment_total: number | null;
          installment_total_amount: number | null;
          kind: string;
          occurred_at: string;
          parceled: boolean;
          period_key: string | null;
          recurrence_label: string | null;
          payment_method: string | null;
          card_id: string | null;
          billing_closing_date: string | null;
          billing_due_date: string | null;
          user_id: string;
        };
        Insert: {
          amount: number;
          category?: string;
          commitment_id?: string | null;
          created_at?: string;
          description?: string;
          id?: string;
          installment_number?: number | null;
          installment_total?: number | null;
          installment_total_amount?: number | null;
          kind: string;
          occurred_at?: string;
          parceled?: boolean;
          period_key?: string | null;
          recurrence_label?: string | null;
          payment_method?: string | null;
          card_id?: string | null;
          billing_closing_date?: string | null;
          billing_due_date?: string | null;
          user_id: string;
        };
        Update: {
          amount?: number;
          category?: string;
          commitment_id?: string | null;
          created_at?: string;
          description?: string;
          id?: string;
          installment_number?: number | null;
          installment_total?: number | null;
          installment_total_amount?: number | null;
          kind?: string;
          occurred_at?: string;
          parceled?: boolean;
          period_key?: string | null;
          recurrence_label?: string | null;
          payment_method?: string | null;
          card_id?: string | null;
          billing_closing_date?: string | null;
          billing_due_date?: string | null;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "transactions_commitment_id_fkey";
            columns: ["commitment_id"];
            isOneToOne: false;
            referencedRelation: "commitments";
            referencedColumns: ["id"];
          },
        ];
      };
    };
    Views: {
      [_ in never]: never;
    };
    Functions: {
      create_chat_transaction: {
        Args: { p_operation: string; p_transaction: Json };
        Returns: string;
      };
      finance_revision: { Args: Record<never, never>; Returns: string };
      apply_commitment_event: { Args: { p_request: Json }; Returns: Json };
      financial_history_page: {
        Args: {
          p_start: string;
          p_end: string;
          p_kind: string;
          p_category: string;
          p_search: string;
          p_offset: number;
        };
        Returns: Json;
      };
      cash_balance_totals: { Args: Record<never, never>; Returns: Json };
      restore_financial_backup: { Args: { p_backup: Json; p_revision?: string }; Returns: Json };
      invoice_balances: { Args: Record<never, never>; Returns: Json };
      adjust_goal_balance: {
        Args: { p_goal: string; p_delta: number; p_operation: string };
        Returns: Json;
      };
      claim_daily_reminder_delivery: {
        Args: {
          p_local_date: string;
          p_max_attempts: number;
          p_notification_type: string;
          p_now: string;
          p_stale_after_seconds: number;
          p_user_id: string;
        };
        Returns: {
          attempt_count: number;
          id: string;
        }[];
      };
      finalize_daily_reminder_delivery: {
        Args: {
          p_delivery_id: string;
          p_expired_subscription_ids?: string[];
          p_nonce: string;
          p_result: string;
          p_signature: string;
          p_timestamp: string;
        };
        Returns: Json;
      };
      prepare_daily_reminder_batch: {
        Args: {
          p_nonce: string;
          p_signature: string;
          p_timestamp: string;
        };
        Returns: {
          attempt_count: number;
          auth: string;
          delivery_id: string;
          endpoint: string;
          p256dh: string;
          subscription_id: string;
        }[];
      };
      record_card_invoice_payment: {
        Args: {
          p_billing_due_date: string;
          p_card_id: string;
          p_idempotency_key: string;
          p_mode: string;
          p_requested_amount: number | string | null;
          p_expected_remaining: number | null;
        };
        Returns: Json;
      };
    };
    Enums: {
      [_ in never]: never;
    };
    CompositeTypes: {
      [_ in never]: never;
    };
  };
};

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">;

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">];

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals;
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R;
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] & DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R;
      }
      ? R
      : never
    : never;

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    keyof DefaultSchema["Tables"] | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals;
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I;
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I;
      }
      ? I
      : never
    : never;

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    keyof DefaultSchema["Tables"] | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals;
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U;
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U;
      }
      ? U
      : never
    : never;

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    keyof DefaultSchema["Enums"] | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals;
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never;

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    keyof DefaultSchema["CompositeTypes"] | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals;
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never;

export const Constants = {
  public: {
    Enums: {},
  },
} as const;
