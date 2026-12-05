// Generated with `supabase gen types typescript` from the migrations in supabase/migrations,
// then narrowed: text columns with a CHECK constraint get their literal union. Regenerate with
// `pnpm db:types` after a schema change and re-apply the narrowing (see the bottom of this file).

export type DocumentFolder = "bylaws" | "meetings" | "plans" | "grant_letters" | "register" | "fundraising" | "other";

export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  public: {
    Tables: {
      agent_tokens: {
        Row: {
          client_name: string | null
          created_at: string
          id: string
          last_used_at: string | null
          mode: "approval" | "live"
          name: string
          revoked_at: string | null
          scopes: string[]
          token_hash: string
        }
        Insert: {
          client_name?: string | null
          created_at?: string
          id?: string
          last_used_at?: string | null
          mode?: "approval" | "live"
          name: string
          revoked_at?: string | null
          scopes?: string[]
          token_hash: string
        }
        Update: {
          client_name?: string | null
          created_at?: string
          id?: string
          last_used_at?: string | null
          mode?: "approval" | "live"
          name?: string
          revoked_at?: string | null
          scopes?: string[]
          token_hash?: string
        }
        Relationships: []
      }
      allocations: {
        Row: {
          approved_by: string | null
          cancelled_at: string | null
          change_reason: string | null
          changed_via: string | null
          cliff_months: number | null
          created_at: string | null
          document_id: string | null
          equity_type: "BSPCE" | "BSA" | "SO"
          exercise_date: string | null
          exercise_price: number | null
          exercised_shares: number
          grant_date: string
          grant_reference: string | null
          id: string
          lapsed_date: string | null
          lapsed_shares: number
          pending_exercise_date: string | null
          pending_exercise_note: string | null
          pending_exercise_shares: number
          shares: number
          signature_date: string | null
          source_document: string | null
          status: "signed" | "promised"
          strike_price: number
          subscription_price: number | null
          termination_date: string | null
          updated_at: string | null
          updated_by: string | null
          user_id: string
          verified_at: string | null
          vesting_months: number | null
          vesting_start_date: string | null
          vesting_yearly_pct: number[] | null
        }
        Insert: {
          approved_by?: string | null
          cancelled_at?: string | null
          change_reason?: string | null
          changed_via?: string | null
          cliff_months?: number | null
          created_at?: string | null
          document_id?: string | null
          equity_type: "BSPCE" | "BSA" | "SO"
          exercise_date?: string | null
          exercise_price?: number | null
          exercised_shares?: number
          grant_date: string
          grant_reference?: string | null
          id?: string
          lapsed_date?: string | null
          lapsed_shares?: number
          pending_exercise_date?: string | null
          pending_exercise_note?: string | null
          pending_exercise_shares?: number
          shares: number
          signature_date?: string | null
          source_document?: string | null
          status?: "signed" | "promised"
          strike_price: number
          subscription_price?: number | null
          termination_date?: string | null
          updated_at?: string | null
          updated_by?: string | null
          user_id: string
          verified_at?: string | null
          vesting_months?: number | null
          vesting_start_date?: string | null
          vesting_yearly_pct?: number[] | null
        }
        Update: {
          approved_by?: string | null
          cancelled_at?: string | null
          change_reason?: string | null
          changed_via?: string | null
          cliff_months?: number | null
          created_at?: string | null
          document_id?: string | null
          equity_type?: "BSPCE" | "BSA" | "SO"
          exercise_date?: string | null
          exercise_price?: number | null
          exercised_shares?: number
          grant_date?: string
          grant_reference?: string | null
          id?: string
          lapsed_date?: string | null
          lapsed_shares?: number
          pending_exercise_date?: string | null
          pending_exercise_note?: string | null
          pending_exercise_shares?: number
          shares?: number
          signature_date?: string | null
          source_document?: string | null
          status?: "signed" | "promised"
          strike_price?: number
          subscription_price?: number | null
          termination_date?: string | null
          updated_at?: string | null
          updated_by?: string | null
          user_id?: string
          verified_at?: string | null
          vesting_months?: number | null
          vesting_start_date?: string | null
          vesting_yearly_pct?: number[] | null
        }
        Relationships: [
          {
            foreignKeyName: "allocations_document_id_fkey"
            columns: ["document_id"]
            isOneToOne: false
            referencedRelation: "documents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "allocations_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      company_facts: {
        Row: {
          approved_by: string | null
          changed_via: string | null
          created_at: string
          created_by: string
          document_id: string | null
          effective_date: string
          id: string
          key: string
          note: string | null
          source_document: string | null
          value: Json
        }
        Insert: {
          approved_by?: string | null
          changed_via?: string | null
          created_at?: string
          created_by: string
          document_id?: string | null
          effective_date: string
          id?: string
          key: string
          note?: string | null
          source_document?: string | null
          value: Json
        }
        Update: {
          approved_by?: string | null
          changed_via?: string | null
          created_at?: string
          created_by?: string
          document_id?: string | null
          effective_date?: string
          id?: string
          key?: string
          note?: string | null
          source_document?: string | null
          value?: Json
        }
        Relationships: [
          {
            foreignKeyName: "company_facts_document_id_fkey"
            columns: ["document_id"]
            isOneToOne: false
            referencedRelation: "documents"
            referencedColumns: ["id"]
          },
        ]
      }
      document_links: {
        Row: {
          allocation_id: string | null
          company_fact_id: string | null
          created_at: string
          created_by: string
          document_id: string
          id: string
          profile_id: string | null
          removed_at: string | null
          removed_by: string | null
        }
        Insert: {
          allocation_id?: string | null
          company_fact_id?: string | null
          created_at?: string
          created_by: string
          document_id: string
          id?: string
          profile_id?: string | null
          removed_at?: string | null
          removed_by?: string | null
        }
        Update: {
          allocation_id?: string | null
          company_fact_id?: string | null
          created_at?: string
          created_by?: string
          document_id?: string
          id?: string
          profile_id?: string | null
          removed_at?: string | null
          removed_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "document_links_allocation_id_fkey"
            columns: ["allocation_id"]
            isOneToOne: false
            referencedRelation: "allocations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "document_links_company_fact_id_fkey"
            columns: ["company_fact_id"]
            isOneToOne: false
            referencedRelation: "company_facts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "document_links_document_id_fkey"
            columns: ["document_id"]
            isOneToOne: false
            referencedRelation: "documents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "document_links_profile_id_fkey"
            columns: ["profile_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      documents: {
        Row: {
          changed_via: string | null
          created_at: string
          created_by: string
          file_name: string
          folder: DocumentFolder
          id: string
          mime_type: string
          note: string | null
          replaces_id: string | null
          sha256: string
          size_bytes: number
          storage_path: string
          superseded_at: string | null
          superseded_by: string | null
          title: string
        }
        Insert: {
          changed_via?: string | null
          created_at?: string
          created_by: string
          file_name: string
          folder: DocumentFolder
          id?: string
          mime_type: string
          note?: string | null
          replaces_id?: string | null
          sha256: string
          size_bytes: number
          storage_path: string
          superseded_at?: string | null
          superseded_by?: string | null
          title: string
        }
        Update: {
          changed_via?: string | null
          created_at?: string
          created_by?: string
          file_name?: string
          folder?: DocumentFolder
          id?: string
          mime_type?: string
          note?: string | null
          replaces_id?: string | null
          sha256?: string
          size_bytes?: number
          storage_path?: string
          superseded_at?: string | null
          superseded_by?: string | null
          title?: string
        }
        Relationships: [
          {
            foreignKeyName: "documents_replaces_id_fkey"
            columns: ["replaces_id"]
            isOneToOne: false
            referencedRelation: "documents"
            referencedColumns: ["id"]
          },
        ]
      }
      equity_audit_log: {
        Row: {
          action: string
          actor: string
          after: Json | null
          approved_by: string | null
          before: Json | null
          created_at: string
          document_id: string | null
          entity: string
          entity_id: string | null
          id: number
          reason: string | null
          source_document: string | null
          via: string | null
        }
        Insert: {
          action: string
          actor: string
          after?: Json | null
          approved_by?: string | null
          before?: Json | null
          created_at?: string
          document_id?: string | null
          entity: string
          entity_id?: string | null
          id?: number
          reason?: string | null
          source_document?: string | null
          via?: string | null
        }
        Update: {
          action?: string
          actor?: string
          after?: Json | null
          approved_by?: string | null
          before?: Json | null
          created_at?: string
          document_id?: string | null
          entity?: string
          entity_id?: string | null
          id?: number
          reason?: string | null
          source_document?: string | null
          via?: string | null
        }
        Relationships: []
      }
      pending_changes: {
        Row: {
          args: Json
          created_at: string
          decided_at: string | null
          decided_by: string | null
          decision_note: string | null
          document_id: string | null
          expires_at: string
          id: string
          preview: Json
          proposed_by: string
          proposed_via: string | null
          reason: string | null
          result: Json | null
          source_document: string | null
          status: "pending" | "applied" | "rejected" | "expired" | "failed"
          summary: string
          target_entity: string | null
          target_id: string | null
          target_version: string | null
          tool: string
        }
        Insert: {
          args: Json
          created_at?: string
          decided_at?: string | null
          decided_by?: string | null
          decision_note?: string | null
          document_id?: string | null
          expires_at?: string
          id?: string
          preview: Json
          proposed_by: string
          proposed_via?: string | null
          reason?: string | null
          result?: Json | null
          source_document?: string | null
          status?: "pending" | "applied" | "rejected" | "expired" | "failed"
          summary: string
          target_entity?: string | null
          target_id?: string | null
          target_version?: string | null
          tool: string
        }
        Update: {
          args?: Json
          created_at?: string
          decided_at?: string | null
          decided_by?: string | null
          decision_note?: string | null
          document_id?: string | null
          expires_at?: string
          id?: string
          preview?: Json
          proposed_by?: string
          proposed_via?: string | null
          reason?: string | null
          result?: Json | null
          source_document?: string | null
          status?: "pending" | "applied" | "rejected" | "expired" | "failed"
          summary?: string
          target_entity?: string | null
          target_id?: string | null
          target_version?: string | null
          tool?: string
        }
        Relationships: [
          {
            foreignKeyName: "pending_changes_document_id_fkey"
            columns: ["document_id"]
            isOneToOne: false
            referencedRelation: "documents"
            referencedColumns: ["id"]
          },
        ]
      }
      profiles: {
        Row: {
          approved_by: string | null
          avatar_url: string | null
          change_reason: string | null
          changed_via: string | null
          created_at: string | null
          document_id: string | null
          email: string
          full_name: string | null
          id: string
          role: "user" | "admin"
          source_document: string | null
          updated_at: string | null
          updated_by: string | null
        }
        Insert: {
          approved_by?: string | null
          avatar_url?: string | null
          change_reason?: string | null
          changed_via?: string | null
          created_at?: string | null
          document_id?: string | null
          email: string
          full_name?: string | null
          id: string
          role?: "user" | "admin"
          source_document?: string | null
          updated_at?: string | null
          updated_by?: string | null
        }
        Update: {
          approved_by?: string | null
          avatar_url?: string | null
          change_reason?: string | null
          changed_via?: string | null
          created_at?: string | null
          document_id?: string | null
          email?: string
          full_name?: string | null
          id?: string
          role?: "user" | "admin"
          source_document?: string | null
          updated_at?: string | null
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "profiles_document_id_fkey"
            columns: ["document_id"]
            isOneToOne: false
            referencedRelation: "documents"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      can_read_document: { Args: { doc: string }; Returns: boolean }
      is_admin: { Args: never; Returns: boolean }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {},
  },
} as const

export type Profile = Database["public"]["Tables"]["profiles"]["Row"];
export type ProfileInsert = Database["public"]["Tables"]["profiles"]["Insert"];
export type ProfileUpdate = Database["public"]["Tables"]["profiles"]["Update"];

export type DbAllocation = Database["public"]["Tables"]["allocations"]["Row"];
export type DbAllocationInsert = Database["public"]["Tables"]["allocations"]["Insert"];
export type DbAllocationUpdate = Database["public"]["Tables"]["allocations"]["Update"];

export type DbCompanyFact = Database["public"]["Tables"]["company_facts"]["Row"];
export type DbAuditLog = Database["public"]["Tables"]["equity_audit_log"]["Row"];
export type DbDocument = Database["public"]["Tables"]["documents"]["Row"];
export type DbDocumentLink = Database["public"]["Tables"]["document_links"]["Row"];
export type DbPendingChange = Database["public"]["Tables"]["pending_changes"]["Row"];
