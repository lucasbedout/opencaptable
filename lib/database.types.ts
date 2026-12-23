// Generated with `supabase gen types typescript --local` from the migrations in supabase/migrations,
// then narrowed: text columns with a CHECK constraint get their literal union. Regenerate after a
// schema change and re-apply the narrowing (see docs/runbook.md "Regenerate types").
//
// Field encryption (docs/encryption.md): the cap-table columns listed in lib/field-codec.server.ts
// are "enc:v1:..." text in the database (allocations.shares, strike_price, ... are text columns
// since 20261208010000_field_encryption.sql). These types describe what the APPLICATION sees through
// tenantDb / codecFrom, which decrypt them: keep the numeric types here when regenerating.

import type { InstrumentKind } from "@/lib/instruments";

export type DocumentFolder = "bylaws" | "meetings" | "plans" | "grant_letters" | "register" | "fundraising" | "other" | "import_source";
export type MemberRole = "owner" | "admin" | "holder";
export type MemberStatus = "invited" | "active" | "declined";
export type LlmProvider = "anthropic" | "openai" | "gateway";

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
          company_id: string
          created_at: string
          created_by: string | null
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
          company_id?: string
          created_at?: string
          created_by?: string | null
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
          company_id?: string
          created_at?: string
          created_by?: string | null
          id?: string
          last_used_at?: string | null
          mode?: "approval" | "live"
          name?: string
          revoked_at?: string | null
          scopes?: string[]
          token_hash?: string
        }
        Relationships: [
          {
            foreignKeyName: "agent_tokens_company_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      allocations: {
        Row: {
          approved_by: string | null
          cancelled_at: string | null
          change_reason: string | null
          changed_via: string | null
          cliff_months: number | null
          company_id: string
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
          company_id?: string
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
          company_id?: string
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
            foreignKeyName: "allocations_company_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "allocations_document_fkey"
            columns: ["company_id", "document_id"]
            isOneToOne: false
            referencedRelation: "documents"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "allocations_member_fkey"
            columns: ["company_id", "user_id"]
            isOneToOne: false
            referencedRelation: "company_members"
            referencedColumns: ["company_id", "user_id"]
          },
        ]
      }
      companies: {
        Row: {
          country: string | null
          created_at: string
          created_by: string | null
          currency: string
          id: string
          name: string
          plan: "free" | "self_host"
          require_mfa: boolean
          setup_completed_at: string | null
          short_name: string
        }
        Insert: {
          country?: string | null
          created_at?: string
          created_by?: string | null
          currency?: string
          id?: string
          name: string
          plan?: "free" | "self_host"
          require_mfa?: boolean
          setup_completed_at?: string | null
          short_name: string
        }
        Update: {
          country?: string | null
          created_at?: string
          created_by?: string | null
          currency?: string
          id?: string
          name?: string
          plan?: "free" | "self_host"
          require_mfa?: boolean
          setup_completed_at?: string | null
          short_name?: string
        }
        Relationships: []
      }
      company_facts: {
        Row: {
          approved_by: string | null
          changed_via: string | null
          company_id: string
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
          company_id?: string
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
          company_id?: string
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
            foreignKeyName: "company_facts_company_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "company_facts_document_fkey"
            columns: ["company_id", "document_id"]
            isOneToOne: false
            referencedRelation: "documents"
            referencedColumns: ["company_id", "id"]
          },
        ]
      }
      company_members: {
        Row: {
          accepted_at: string | null
          approved_by: string | null
          change_reason: string | null
          changed_via: string | null
          company_id: string
          created_at: string
          document_id: string | null
          email: string
          full_name: string | null
          id: string
          invited_by: string | null
          role: MemberRole
          source_document: string | null
          status: MemberStatus
          updated_at: string
          updated_by: string | null
          user_id: string
        }
        Insert: {
          accepted_at?: string | null
          approved_by?: string | null
          change_reason?: string | null
          changed_via?: string | null
          company_id?: string
          created_at?: string
          document_id?: string | null
          email: string
          full_name?: string | null
          id?: string
          invited_by?: string | null
          role?: MemberRole
          source_document?: string | null
          status?: MemberStatus
          updated_at?: string
          updated_by?: string | null
          user_id: string
        }
        Update: {
          accepted_at?: string | null
          approved_by?: string | null
          change_reason?: string | null
          changed_via?: string | null
          company_id?: string
          created_at?: string
          document_id?: string | null
          email?: string
          full_name?: string | null
          id?: string
          invited_by?: string | null
          role?: MemberRole
          source_document?: string | null
          status?: MemberStatus
          updated_at?: string
          updated_by?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "company_members_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "company_members_document_fkey"
            columns: ["company_id", "document_id"]
            isOneToOne: false
            referencedRelation: "documents"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "company_members_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      company_secrets: {
        Row: {
          ciphertext: string
          company_id: string
          key_hint: string
          provider: LlmProvider
          updated_at: string
          updated_by: string
        }
        Insert: {
          ciphertext: string
          company_id?: string
          key_hint: string
          provider: LlmProvider
          updated_at?: string
          updated_by: string
        }
        Update: {
          ciphertext?: string
          company_id?: string
          key_hint?: string
          provider?: LlmProvider
          updated_at?: string
          updated_by?: string
        }
        Relationships: [
          {
            foreignKeyName: "company_secrets_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: true
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      company_usage: {
        Row: {
          company_id: string
          documents: number
          pages: number
          period: string
          updated_at: string
        }
        Insert: {
          company_id?: string
          documents?: number
          pages?: number
          period: string
          updated_at?: string
        }
        Update: {
          company_id?: string
          documents?: number
          pages?: number
          period?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "company_usage_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      document_links: {
        Row: {
          allocation_id: string | null
          company_fact_id: string | null
          company_id: string
          created_at: string
          created_by: string
          document_id: string
          id: string
          profile_id: string | null
          removed_at: string | null
          removed_by: string | null
          shareholder_account_id: string | null
        }
        Insert: {
          allocation_id?: string | null
          company_fact_id?: string | null
          company_id?: string
          created_at?: string
          created_by: string
          document_id: string
          id?: string
          profile_id?: string | null
          removed_at?: string | null
          removed_by?: string | null
          shareholder_account_id?: string | null
        }
        Update: {
          allocation_id?: string | null
          company_fact_id?: string | null
          company_id?: string
          created_at?: string
          created_by?: string
          document_id?: string
          id?: string
          profile_id?: string | null
          removed_at?: string | null
          removed_by?: string | null
          shareholder_account_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "document_links_account_fkey"
            columns: ["company_id", "shareholder_account_id"]
            isOneToOne: false
            referencedRelation: "shareholder_accounts"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "document_links_allocation_fkey"
            columns: ["company_id", "allocation_id"]
            isOneToOne: false
            referencedRelation: "allocations"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "document_links_company_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "document_links_document_fkey"
            columns: ["company_id", "document_id"]
            isOneToOne: false
            referencedRelation: "documents"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "document_links_fact_fkey"
            columns: ["company_id", "company_fact_id"]
            isOneToOne: false
            referencedRelation: "company_facts"
            referencedColumns: ["company_id", "id"]
          },
          {
            foreignKeyName: "document_links_member_fkey"
            columns: ["company_id", "profile_id"]
            isOneToOne: false
            referencedRelation: "company_members"
            referencedColumns: ["company_id", "user_id"]
          },
        ]
      }
      documents: {
        Row: {
          archived_at: string | null
          archived_by: string | null
          changed_via: string | null
          company_id: string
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
          archived_at?: string | null
          archived_by?: string | null
          changed_via?: string | null
          company_id?: string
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
          archived_at?: string | null
          archived_by?: string | null
          changed_via?: string | null
          company_id?: string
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
            foreignKeyName: "documents_company_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "documents_replaces_fkey"
            columns: ["company_id", "replaces_id"]
            isOneToOne: false
            referencedRelation: "documents"
            referencedColumns: ["company_id", "id"]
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
          company_id: string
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
          company_id?: string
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
          company_id?: string
          created_at?: string
          document_id?: string | null
          entity?: string
          entity_id?: string | null
          id?: number
          reason?: string | null
          source_document?: string | null
          via?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "equity_audit_log_company_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      mfa_recovery_codes: {
        Row: {
          code_hash: string
          created_at: string
          id: number
          used_at: string | null
          user_id: string
        }
        Insert: {
          code_hash: string
          created_at?: string
          id?: never
          used_at?: string | null
          user_id: string
        }
        Update: {
          code_hash?: string
          created_at?: string
          id?: never
          used_at?: string | null
          user_id?: string
        }
        Relationships: []
      }
      pending_changes: {
        Row: {
          args: Json
          batch_id: string | null
          company_id: string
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
          batch_id?: string | null
          company_id?: string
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
          batch_id?: string | null
          company_id?: string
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
            foreignKeyName: "pending_changes_company_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pending_changes_document_fkey"
            columns: ["company_id", "document_id"]
            isOneToOne: false
            referencedRelation: "documents"
            referencedColumns: ["company_id", "id"]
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
          role: "user" | "admin" | null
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
          role?: "user" | "admin" | null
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
          role?: "user" | "admin" | null
          source_document?: string | null
          updated_at?: string | null
          updated_by?: string | null
        }
        Relationships: []
      }
      rate_limits: {
        Row: {
          bucket: string
          hits: number
          window_start: string
        }
        Insert: {
          bucket: string
          hits?: number
          window_start: string
        }
        Update: {
          bucket?: string
          hits?: number
          window_start?: string
        }
        Relationships: []
      }
      app_errors: {
        Row: {
          id: string
          created_at: string
          source: string
          fingerprint: string
          message: string
          path: string | null
          digest: string | null
          route_type: string | null
          stack: string | null
          user_agent: string | null
          release: string | null
          alerted: boolean
        }
        Insert: {
          id?: string
          created_at?: string
          source: string
          fingerprint: string
          message: string
          path?: string | null
          digest?: string | null
          route_type?: string | null
          stack?: string | null
          user_agent?: string | null
          release?: string | null
          alerted?: boolean
        }
        Update: {
          id?: string
          created_at?: string
          source?: string
          fingerprint?: string
          message?: string
          path?: string | null
          digest?: string | null
          route_type?: string | null
          stack?: string | null
          user_agent?: string | null
          release?: string | null
          alerted?: boolean
        }
        Relationships: []
      }
      email_reminders: {
        Row: {
          id: string
          company_id: string | null
          user_id: string
          kind: "import" | "secure" | "apply" | "invite"
          sent_at: string
          resend_id: string | null
        }
        Insert: {
          id?: string
          company_id?: string | null
          user_id: string
          kind: "import" | "secure" | "apply" | "invite"
          sent_at?: string
          resend_id?: string | null
        }
        Update: {
          id?: string
          company_id?: string | null
          user_id?: string
          kind?: "import" | "secure" | "apply" | "invite"
          sent_at?: string
          resend_id?: string | null
        }
        Relationships: []
      }
      email_preferences: {
        Row: {
          user_id: string
          reminders_opt_out: boolean
          updated_at: string
        }
        Insert: {
          user_id: string
          reminders_opt_out?: boolean
          updated_at?: string
        }
        Update: {
          user_id?: string
          reminders_opt_out?: boolean
          updated_at?: string
        }
        Relationships: []
      }
      onboarding_events: {
        Row: {
          id: string
          at: string
          company_id: string | null
          user_id: string
          step: string
          ok: boolean
          detail: string | null
          user_agent: string | null
        }
        Insert: {
          id?: string
          at?: string
          company_id?: string | null
          user_id: string
          step: string
          ok?: boolean
          detail?: string | null
          user_agent?: string | null
        }
        Update: {
          id?: string
          at?: string
          company_id?: string | null
          user_id?: string
          step?: string
          ok?: boolean
          detail?: string | null
          user_agent?: string | null
        }
        Relationships: []
      }
      webhook_endpoints: {
        Row: {
          active: boolean
          company_id: string
          created_at: string
          created_by: string
          description: string | null
          disabled_at: string | null
          disabled_reason: string | null
          events: string[]
          failure_count: number
          id: string
          secret_ciphertext: string
          updated_at: string
          updated_by: string | null
          url: string
        }
        Insert: {
          active?: boolean
          company_id?: string
          created_at?: string
          created_by: string
          description?: string | null
          disabled_at?: string | null
          disabled_reason?: string | null
          events: string[]
          failure_count?: number
          id?: string
          secret_ciphertext: string
          updated_at?: string
          updated_by?: string | null
          url: string
        }
        Update: {
          active?: boolean
          company_id?: string
          created_at?: string
          created_by?: string
          description?: string | null
          disabled_at?: string | null
          disabled_reason?: string | null
          events?: string[]
          failure_count?: number
          id?: string
          secret_ciphertext?: string
          updated_at?: string
          updated_by?: string | null
          url?: string
        }
        Relationships: [
          {
            foreignKeyName: "webhook_endpoints_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "companies"
            referencedColumns: ["id"]
          },
        ]
      }
      webhook_deliveries: {
        Row: {
          attempts: number
          company_id: string
          created_at: string
          delivered_at: string | null
          endpoint_id: string
          event_id: string
          event_type: string
          id: string
          last_error: string | null
          last_status_code: number | null
          next_attempt_at: string | null
          payload: Json
          status: "pending" | "delivered" | "failed"
        }
        Insert: {
          attempts?: number
          company_id?: string
          created_at?: string
          delivered_at?: string | null
          endpoint_id: string
          event_id: string
          event_type: string
          id?: string
          last_error?: string | null
          last_status_code?: number | null
          next_attempt_at?: string | null
          payload: Json
          status?: "pending" | "delivered" | "failed"
        }
        Update: {
          attempts?: number
          company_id?: string
          created_at?: string
          delivered_at?: string | null
          endpoint_id?: string
          event_id?: string
          event_type?: string
          id?: string
          last_error?: string | null
          last_status_code?: number | null
          next_attempt_at?: string | null
          payload?: Json
          status?: "pending" | "delivered" | "failed"
        }
        Relationships: [
          {
            foreignKeyName: "webhook_deliveries_endpoint_fkey"
            columns: ["company_id", "endpoint_id"]
            isOneToOne: false
            referencedRelation: "webhook_endpoints"
            referencedColumns: ["company_id", "id"]
          },
        ]
      }
      shareholder_accounts: {
        Row: {
          account_number: number
          address: string | null
          approved_by: string | null
          archived_at: string | null
          birth_date: string | null
          birth_place: string | null
          change_reason: string | null
          changed_via: string | null
          company_id: string
          created_at: string
          created_by: string
          display_name: string
          document_id: string | null
          email: string | null
          first_name: string | null
          holder_group: "founder" | "investor" | "employee" | "other" | null
          id: string
          kind: "individual" | "legal_entity"
          last_name: string | null
          legal_form: string | null
          legal_name: string | null
          nationality: string | null
          note: string | null
          registration_number: string | null
          representative: string | null
          source_document: string | null
          source_id: string | null
          source_key: string | null
          updated_at: string
          updated_by: string | null
          user_id: string | null
        }
        Insert: {
          account_number?: number
          address?: string | null
          approved_by?: string | null
          archived_at?: string | null
          birth_date?: string | null
          birth_place?: string | null
          change_reason?: string | null
          changed_via?: string | null
          company_id?: string
          created_at?: string
          created_by: string
          display_name: string
          document_id?: string | null
          email?: string | null
          first_name?: string | null
          holder_group?: "founder" | "investor" | "employee" | "other" | null
          id?: string
          kind: "individual" | "legal_entity"
          last_name?: string | null
          legal_form?: string | null
          legal_name?: string | null
          nationality?: string | null
          note?: string | null
          registration_number?: string | null
          representative?: string | null
          source_document?: string | null
          source_id?: string | null
          source_key?: string | null
          updated_at?: string
          updated_by?: string | null
          user_id?: string | null
        }
        Update: {
          account_number?: number
          address?: string | null
          approved_by?: string | null
          archived_at?: string | null
          birth_date?: string | null
          birth_place?: string | null
          change_reason?: string | null
          changed_via?: string | null
          company_id?: string
          created_at?: string
          created_by?: string
          display_name?: string
          document_id?: string | null
          email?: string | null
          first_name?: string | null
          holder_group?: "founder" | "investor" | "employee" | "other" | null
          id?: string
          kind?: "individual" | "legal_entity"
          last_name?: string | null
          legal_form?: string | null
          legal_name?: string | null
          nationality?: string | null
          note?: string | null
          registration_number?: string | null
          representative?: string | null
          source_document?: string | null
          source_id?: string | null
          source_key?: string | null
          updated_at?: string
          updated_by?: string | null
          user_id?: string | null
        }
        Relationships: []
      }
      security_classes: {
        Row: {
          approved_by: string | null
          attached_to_class_id: string | null
          category: "share" | "right" | null
          change_reason: string | null
          changed_via: string | null
          characteristics: string | null
          code: string
          code_key: string
          company_id: string
          created_at: string
          created_by: string
          created_on: string
          currency: string
          document_id: string | null
          exercise_price: number | null
          exercise_ratio_denominator: number | null
          exercise_ratio_numerator: number | null
          expires_on: string | null
          id: string
          kind: InstrumentKind
          name: string
          nominal_value: number | null
          retired_on: string | null
          source_document: string | null
          source_id: string | null
          source_key: string | null
          underlying_class_id: string | null
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          approved_by?: string | null
          attached_to_class_id?: string | null
          category?: "share" | "right" | null
          change_reason?: string | null
          changed_via?: string | null
          characteristics?: string | null
          code: string
          code_key?: string
          company_id?: string
          created_at?: string
          created_by: string
          created_on: string
          currency?: string
          document_id?: string | null
          exercise_price?: number | null
          exercise_ratio_denominator?: number | null
          exercise_ratio_numerator?: number | null
          expires_on?: string | null
          id?: string
          kind: InstrumentKind
          name: string
          nominal_value?: number | null
          retired_on?: string | null
          source_document?: string | null
          source_id?: string | null
          source_key?: string | null
          underlying_class_id?: string | null
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          approved_by?: string | null
          attached_to_class_id?: string | null
          category?: "share" | "right" | null
          change_reason?: string | null
          changed_via?: string | null
          characteristics?: string | null
          code?: string
          code_key?: string
          company_id?: string
          created_at?: string
          created_by?: string
          created_on?: string
          currency?: string
          document_id?: string | null
          exercise_price?: number | null
          exercise_ratio_denominator?: number | null
          exercise_ratio_numerator?: number | null
          expires_on?: string | null
          id?: string
          kind?: InstrumentKind
          name?: string
          nominal_value?: number | null
          retired_on?: string | null
          source_document?: string | null
          source_id?: string | null
          source_key?: string | null
          underlying_class_id?: string | null
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: []
      }
      security_class_terms: {
        Row: {
          approved_by: string | null
          change_reason: string | null
          changed_via: string | null
          company_id: string
          created_at: string
          created_by: string
          effective_date: string
          exercise_price: number | null
          id: string
          ratio_denominator: number | null
          ratio_numerator: number | null
          security_class_id: string
          source_operation_id: string | null
        }
        Insert: {
          approved_by?: string | null
          change_reason?: string | null
          changed_via?: string | null
          company_id?: string
          created_at?: string
          created_by: string
          effective_date: string
          exercise_price?: number | null
          id?: string
          ratio_denominator?: number | null
          ratio_numerator?: number | null
          security_class_id: string
          source_operation_id?: string | null
        }
        Update: {
          approved_by?: string | null
          change_reason?: string | null
          changed_via?: string | null
          company_id?: string
          created_at?: string
          created_by?: string
          effective_date?: string
          exercise_price?: number | null
          id?: string
          ratio_denominator?: number | null
          ratio_numerator?: number | null
          security_class_id?: string
          source_operation_id?: string | null
        }
        Relationships: []
      }
      share_pools: {
        Row: {
          approved_by: string | null
          change_reason: string | null
          changed_via: string | null
          company_id: string
          created_at: string
          created_by: string
          id: string
          name: string
          name_key: string
          returns_lapsed: boolean
          security_class_id: string
          source_id: string | null
          source_key: string | null
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          approved_by?: string | null
          change_reason?: string | null
          changed_via?: string | null
          company_id?: string
          created_at?: string
          created_by: string
          id?: string
          name: string
          name_key?: string
          returns_lapsed?: boolean
          security_class_id: string
          source_id?: string | null
          source_key?: string | null
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          approved_by?: string | null
          change_reason?: string | null
          changed_via?: string | null
          company_id?: string
          created_at?: string
          created_by?: string
          id?: string
          name?: string
          name_key?: string
          returns_lapsed?: boolean
          security_class_id?: string
          source_id?: string | null
          source_key?: string | null
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: []
      }
      pool_authorizations: {
        Row: {
          approved_by: string | null
          authorized_on: string
          change_reason: string | null
          changed_via: string | null
          company_id: string
          created_at: string
          created_by: string
          document_id: string | null
          expires_on: string | null
          id: string
          pool_id: string
          quantity: number
          resolution: string | null
          source_document: string | null
          source_id: string | null
          source_key: string | null
        }
        Insert: {
          approved_by?: string | null
          authorized_on: string
          change_reason?: string | null
          changed_via?: string | null
          company_id?: string
          created_at?: string
          created_by: string
          document_id?: string | null
          expires_on?: string | null
          id?: string
          pool_id: string
          quantity: number
          resolution?: string | null
          source_document?: string | null
          source_id?: string | null
          source_key?: string | null
        }
        Update: {
          approved_by?: string | null
          authorized_on?: string
          change_reason?: string | null
          changed_via?: string | null
          company_id?: string
          created_at?: string
          created_by?: string
          document_id?: string | null
          expires_on?: string | null
          id?: string
          pool_id?: string
          quantity?: number
          resolution?: string | null
          source_document?: string | null
          source_id?: string | null
          source_key?: string | null
        }
        Relationships: []
      }
      register_counters: {
        Row: {
          company_id: string
          last_operation_number: number
          ledger_version: number
        }
        Insert: {
          company_id?: string
          last_operation_number?: number
          ledger_version?: number
        }
        Update: {
          company_id?: string
          last_operation_number?: number
          ledger_version?: number
        }
        Relationships: []
      }
      register_operations: {
        Row: {
          adjustment: boolean
          approved_at: string
          approved_by: string
          change_reason: string | null
          changed_via: string | null
          company_id: string
          corrects_operation_id: string | null
          created_by: string
          description: string | null
          effective_date: string
          evidence_document_id: string | null
          id: string
          inscription_date: string | null
          inscription_date_inferred: boolean
          kind: "issuance" | "transfer" | "conversion" | "split" | "exercise" | "cancellation" | "correction"
          nominal_value_after: number | null
          operation_number: number | null
          posted_at: string | null
          ratio_denominator: number | null
          ratio_numerator: number | null
          recorded_at: string
          rounding: "down" | "up" | "nearest" | null
          security_class_id: string | null
          source_document: string | null
          source_id: string | null
          source_key: string | null
          status: "pending" | "posted" | "withdrawn"
          unit_price: number | null
        }
        Insert: {
          adjustment?: boolean
          approved_at?: string
          approved_by: string
          change_reason?: string | null
          changed_via?: string | null
          company_id?: string
          corrects_operation_id?: string | null
          created_by: string
          description?: string | null
          effective_date: string
          evidence_document_id?: string | null
          id?: string
          inscription_date?: string | null
          inscription_date_inferred?: boolean
          kind: "issuance" | "transfer" | "conversion" | "split" | "exercise" | "cancellation" | "correction"
          nominal_value_after?: number | null
          operation_number?: number | null
          posted_at?: string | null
          ratio_denominator?: number | null
          ratio_numerator?: number | null
          recorded_at?: string
          rounding?: "down" | "up" | "nearest" | null
          security_class_id?: string | null
          source_document?: string | null
          source_id?: string | null
          source_key?: string | null
          status?: "pending" | "posted" | "withdrawn"
          unit_price?: number | null
        }
        Update: {
          adjustment?: boolean
          approved_at?: string
          approved_by?: string
          change_reason?: string | null
          changed_via?: string | null
          company_id?: string
          corrects_operation_id?: string | null
          created_by?: string
          description?: string | null
          effective_date?: string
          evidence_document_id?: string | null
          id?: string
          inscription_date?: string | null
          inscription_date_inferred?: boolean
          kind?: "issuance" | "transfer" | "conversion" | "split" | "exercise" | "cancellation" | "correction"
          nominal_value_after?: number | null
          operation_number?: number | null
          posted_at?: string | null
          ratio_denominator?: number | null
          ratio_numerator?: number | null
          recorded_at?: string
          rounding?: "down" | "up" | "nearest" | null
          security_class_id?: string | null
          source_document?: string | null
          source_id?: string | null
          source_key?: string | null
          status?: "pending" | "posted" | "withdrawn"
          unit_price?: number | null
        }
        Relationships: []
      }
      register_lines: {
        Row: {
          account_id: string
          company_id: string
          id: string
          line_no: number
          operation_id: string
          pool_effect: "grant" | "return" | "forfeit" | "exercise" | null
          pool_id: string | null
          quantity: number
          reverses_line_id: string | null
          security_class_id: string
        }
        Insert: {
          account_id: string
          company_id?: string
          id?: string
          line_no: number
          operation_id: string
          pool_effect?: "grant" | "return" | "forfeit" | "exercise" | null
          pool_id?: string | null
          quantity: number
          reverses_line_id?: string | null
          security_class_id: string
        }
        Update: {
          account_id?: string
          company_id?: string
          id?: string
          line_no?: number
          operation_id?: string
          pool_effect?: "grant" | "return" | "forfeit" | "exercise" | null
          pool_id?: string | null
          quantity?: number
          reverses_line_id?: string | null
          security_class_id?: string
        }
        Relationships: []
      }
      register_grant_links: {
        Row: {
          allocation_id: string
          change_reason: string | null
          changed_via: string | null
          company_id: string
          created_at: string
          created_by: string
          id: string
          line_id: string
          removed_at: string | null
          removed_by: string | null
        }
        Insert: {
          allocation_id: string
          change_reason?: string | null
          changed_via?: string | null
          company_id?: string
          created_at?: string
          created_by: string
          id?: string
          line_id: string
          removed_at?: string | null
          removed_by?: string | null
        }
        Update: {
          allocation_id?: string
          change_reason?: string | null
          changed_via?: string | null
          company_id?: string
          created_at?: string
          created_by?: string
          id?: string
          line_id?: string
          removed_at?: string | null
          removed_by?: string | null
        }
        Relationships: []
      }
      register_import_batches: {
        Row: {
          approved_by: string | null
          as_of: string | null
          change_reason: string | null
          changed_via: string | null
          company_id: string
          created_at: string
          created_by: string
          id: string
          label: string | null
          last_error: string | null
          last_error_at: string | null
          publish_result: Json | null
          published_at: string | null
          published_by: string | null
          purged_at: string | null
          resolutions: Json
          sheets: Json
          source: string
          staging_expires_at: string
          status: "staged" | "published" | "abandoned"
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          approved_by?: string | null
          as_of?: string | null
          change_reason?: string | null
          changed_via?: string | null
          company_id?: string
          created_at?: string
          created_by: string
          id?: string
          label?: string | null
          last_error?: string | null
          last_error_at?: string | null
          publish_result?: Json | null
          published_at?: string | null
          published_by?: string | null
          purged_at?: string | null
          resolutions: Json
          sheets: Json
          source?: string
          staging_expires_at?: string
          status?: "staged" | "published" | "abandoned"
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          approved_by?: string | null
          as_of?: string | null
          change_reason?: string | null
          changed_via?: string | null
          company_id?: string
          created_at?: string
          created_by?: string
          id?: string
          label?: string | null
          last_error?: string | null
          last_error_at?: string | null
          publish_result?: Json | null
          published_at?: string | null
          published_by?: string | null
          purged_at?: string | null
          resolutions?: Json
          sheets?: Json
          source?: string
          staging_expires_at?: string
          status?: "staged" | "published" | "abandoned"
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: []
      }
      register_import_files: {
        Row: {
          batch_id: string
          company_id: string
          created_at: string
          document_id: string | null
          file_index: number
          file_name: string
          id: string
          purged_at: string | null
          released_at: string | null
          sha256: string
          size_bytes: number
          staging_path: string | null
        }
        Insert: {
          batch_id: string
          company_id?: string
          created_at?: string
          document_id?: string | null
          file_index: number
          file_name: string
          id?: string
          purged_at?: string | null
          released_at?: string | null
          sha256: string
          size_bytes: number
          staging_path?: string | null
        }
        Update: {
          batch_id?: string
          company_id?: string
          created_at?: string
          document_id?: string | null
          file_index?: number
          file_name?: string
          id?: string
          purged_at?: string | null
          released_at?: string | null
          sha256?: string
          size_bytes?: number
          staging_path?: string | null
        }
        Relationships: []
      }
      register_import_rows: {
        Row: {
          batch_id: string
          company_id: string
          data: Json
          file_index: number
          id: string
          issues: Json
          role: "accounts" | "classes" | "pools" | "movements" | "cap_table"
          row_number: number
          sheet: string
          source_id: string
          source_id_derived: boolean
        }
        Insert: {
          batch_id: string
          company_id?: string
          data: Json
          file_index: number
          id?: string
          issues: Json
          role: "accounts" | "classes" | "pools" | "movements" | "cap_table"
          row_number: number
          sheet: string
          source_id: string
          source_id_derived?: boolean
        }
        Update: {
          batch_id?: string
          company_id?: string
          data?: Json
          file_index?: number
          id?: string
          issues?: Json
          role?: "accounts" | "classes" | "pools" | "movements" | "cap_table"
          row_number?: number
          sheet?: string
          source_id?: string
          source_id_derived?: boolean
        }
        Relationships: []
      }
      register_evidence: {
        Row: {
          approved_by: string | null
          change_reason: string | null
          changed_via: string | null
          company_id: string
          created_at: string
          created_by: string
          document_id: string
          entity: "operation" | "account" | "class" | "authorization" | "valuation" | "grant"
          entity_id: string
          id: string
          note: string | null
          removed_at: string | null
          removed_by: string | null
          role: "signed_original" | "signature_evidence" | "minutes" | "supporting"
          sha256_at_link: string
          signature_method: "handwritten" | "electronic_simple" | "electronic_advanced" | "electronic_qualified" | null
          signature_reference: string | null
          signed_on: string | null
          signers: string | null
        }
        Insert: {
          approved_by?: string | null
          change_reason?: string | null
          changed_via?: string | null
          company_id?: string
          created_at?: string
          created_by: string
          document_id: string
          entity: "operation" | "account" | "class" | "authorization" | "valuation" | "grant"
          entity_id: string
          id?: string
          note?: string | null
          removed_at?: string | null
          removed_by?: string | null
          role: "signed_original" | "signature_evidence" | "minutes" | "supporting"
          sha256_at_link: string
          signature_method?: "handwritten" | "electronic_simple" | "electronic_advanced" | "electronic_qualified" | null
          signature_reference?: string | null
          signed_on?: string | null
          signers?: string | null
        }
        Update: {
          approved_by?: string | null
          change_reason?: string | null
          changed_via?: string | null
          company_id?: string
          created_at?: string
          created_by?: string
          document_id?: string
          entity?: "operation" | "account" | "class" | "authorization" | "valuation" | "grant"
          entity_id?: string
          id?: string
          note?: string | null
          removed_at?: string | null
          removed_by?: string | null
          role?: "signed_original" | "signature_evidence" | "minutes" | "supporting"
          sha256_at_link?: string
          signature_method?: "handwritten" | "electronic_simple" | "electronic_advanced" | "electronic_qualified" | null
          signature_reference?: string | null
          signed_on?: string | null
          signers?: string | null
        }
        Relationships: []
      }
      register_valuations: {
        Row: {
          approved_by: string | null
          basis: string | null
          change_reason: string | null
          changed_via: string | null
          company_id: string
          created_at: string
          created_by: string
          currency: string
          id: string
          method: "financing_round" | "independent_appraisal" | "board_decision" | "formula" | "transaction" | "other"
          price_per_unit: number
          replaces_id: string | null
          security_class_id: string
          source_id: string | null
          source_key: string | null
          valued_on: string
        }
        Insert: {
          approved_by?: string | null
          basis?: string | null
          change_reason?: string | null
          changed_via?: string | null
          company_id?: string
          created_at?: string
          created_by: string
          currency?: string
          id?: string
          method: "financing_round" | "independent_appraisal" | "board_decision" | "formula" | "transaction" | "other"
          price_per_unit: number
          replaces_id?: string | null
          security_class_id: string
          source_id?: string | null
          source_key?: string | null
          valued_on: string
        }
        Update: {
          approved_by?: string | null
          basis?: string | null
          change_reason?: string | null
          changed_via?: string | null
          company_id?: string
          created_at?: string
          created_by?: string
          currency?: string
          id?: string
          method?: "financing_round" | "independent_appraisal" | "board_decision" | "formula" | "transaction" | "other"
          price_per_unit?: number
          replaces_id?: string | null
          security_class_id?: string
          source_id?: string | null
          source_key?: string | null
          valued_on?: string
        }
        Relationships: []
      }
      register_grant_vesting: {
        Row: {
          approved_by: string | null
          change_reason: string | null
          changed_via: string | null
          cliff_months: number
          company_id: string
          created_at: string
          created_by: string
          document_id: string | null
          id: string
          line_id: string
          replaces_id: string | null
          source_document: string | null
          total_months: number
          vesting_end_date: string | null
          vesting_start_date: string
        }
        Insert: {
          approved_by?: string | null
          change_reason?: string | null
          changed_via?: string | null
          cliff_months: number
          company_id?: string
          created_at?: string
          created_by: string
          document_id?: string | null
          id?: string
          line_id: string
          replaces_id?: string | null
          source_document?: string | null
          total_months: number
          vesting_end_date?: string | null
          vesting_start_date: string
        }
        Update: {
          approved_by?: string | null
          change_reason?: string | null
          changed_via?: string | null
          cliff_months?: number
          company_id?: string
          created_at?: string
          created_by?: string
          document_id?: string | null
          id?: string
          line_id?: string
          replaces_id?: string | null
          source_document?: string | null
          total_months?: number
          vesting_end_date?: string | null
          vesting_start_date?: string
        }
        Relationships: []
      }
    }
    Views: {
      onboarding_funnel: {
        Row: {
          day: string | null
          step: string | null
          people_ok: number | null
          people_failed: number | null
          events: number | null
        }
        Relationships: []
      }
    }
    Functions: {
      can_read_document: { Args: { doc: string }; Returns: boolean }
      can_read_profile: { Args: { profile: string }; Returns: boolean }
      is_company_admin: { Args: { company: string }; Returns: boolean }
      is_member: { Args: { company: string }; Returns: boolean }
      mfa_replace_recovery_codes: {
        Args: { p_hashes: string[]; p_user: string }
        Returns: number
      }
      mfa_revoke_sessions: {
        Args: { p_keep?: string; p_user: string }
        Returns: number
      }
      rate_limit_hit: {
        Args: { p_bucket: string; p_max: number; p_window_seconds: number }
        Returns: boolean
      }
      webhook_due_companies: {
        Args: { p_limit?: number }
        Returns: string[]
      }
      encrypt_backfill: {
        Args: { p_table: string; p_company: string; p_id: string; p_values: Json }
        Returns: number
      }
      in_encrypt_backfill: {
        Args: Record<PropertyKey, never>
        Returns: boolean
      }
      reserve_import_usage: {
        Args: {
          p_company: string
          p_documents: number
          p_max_documents: number
          p_max_pages: number
          p_pages: number
        }
        Returns: boolean
      }
      reserve_invite_email: {
        Args: {
          p_company: string
          p_domain: string
        }
        Returns: Json
      }
      settle_invite_email: {
        Args: {
          p_company: string
          p_id: string
          p_status: string
        }
        Returns: undefined
      }
      invite_declined_recently: {
        Args: {
          p_company: string
          p_email: string
        }
        Returns: boolean
      }
      company_setup_state: {
        Args: {
          p_company: string
          p_user: string
        }
        Returns: Json
      }
      reminder_candidates: {
        Args: Record<PropertyKey, never>
        Returns: {
          user_id: string
          company_id: string
          role: string
          email: string
          full_name: string | null
          company_short_name: string
          company_created_at: string
          mfa_verified_at: string | null
          real_drafts: number
          first_draft_at: string | null
          first_grant_at: string | null
          invited: boolean
          opted_out: boolean
        }[]
      }
      decline_invitation: {
        Args: {
          p_company: string
          p_user: string
          p_actor: string
        }
        Returns: string
      }
      reserve_invite_recipient: {
        Args: {
          p_hmac: string
        }
        Returns: Json
      }
      settle_invite_recipient: {
        Args: {
          p_id: string
          p_status: string
        }
        Returns: undefined
      }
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

export type DbCompany = Database["public"]["Tables"]["companies"]["Row"];
export type DbMember = Database["public"]["Tables"]["company_members"]["Row"];

export type DbAllocation = Database["public"]["Tables"]["allocations"]["Row"];
export type DbAllocationInsert = Database["public"]["Tables"]["allocations"]["Insert"];
export type DbAllocationUpdate = Database["public"]["Tables"]["allocations"]["Update"];

export type DbCompanyFact = Database["public"]["Tables"]["company_facts"]["Row"];
export type DbAuditLog = Database["public"]["Tables"]["equity_audit_log"]["Row"];
export type DbDocument = Database["public"]["Tables"]["documents"]["Row"];
export type DbDocumentLink = Database["public"]["Tables"]["document_links"]["Row"];
export type DbPendingChange = Database["public"]["Tables"]["pending_changes"]["Row"];
export type DbWebhookEndpoint = Database["public"]["Tables"]["webhook_endpoints"]["Row"];
export type DbWebhookDelivery = Database["public"]["Tables"]["webhook_deliveries"]["Row"];

export type DbShareholderAccount = Database["public"]["Tables"]["shareholder_accounts"]["Row"];
export type DbSecurityClass = Database["public"]["Tables"]["security_classes"]["Row"];
export type DbSharePool = Database["public"]["Tables"]["share_pools"]["Row"];
export type DbPoolAuthorization = Database["public"]["Tables"]["pool_authorizations"]["Row"];
export type DbRegisterOperation = Database["public"]["Tables"]["register_operations"]["Row"];
export type DbRegisterLine = Database["public"]["Tables"]["register_lines"]["Row"];
export type DbRegisterImportBatch = Database["public"]["Tables"]["register_import_batches"]["Row"];
export type DbRegisterImportFile = Database["public"]["Tables"]["register_import_files"]["Row"];
export type DbRegisterImportRow = Database["public"]["Tables"]["register_import_rows"]["Row"];
export type DbRegisterEvidence = Database["public"]["Tables"]["register_evidence"]["Row"];
export type DbRegisterValuation = Database["public"]["Tables"]["register_valuations"]["Row"];
export type DbSecurityClassTerms = Database["public"]["Tables"]["security_class_terms"]["Row"];
export type DbRegisterGrantLink = Database["public"]["Tables"]["register_grant_links"]["Row"];
export type DbRegisterGrantVesting = Database["public"]["Tables"]["register_grant_vesting"]["Row"];
