export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  graphql_public: {
    Tables: {
      [_ in never]: never
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      graphql: {
        Args: {
          extensions?: Json
          operationName?: string
          query?: string
          variables?: Json
        }
        Returns: Json
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
  public: {
    Tables: {
      ai_model_master: {
        Row: {
          algorithm: string
          created_at: string
          framework: string
          is_active: boolean
          model_id: string
          model_name: string
          model_type: Database["public"]["Enums"]["model_type"]
          parameters: Json
          version: string
        }
        Insert: {
          algorithm: string
          created_at?: string
          framework: string
          is_active?: boolean
          model_id?: string
          model_name: string
          model_type: Database["public"]["Enums"]["model_type"]
          parameters?: Json
          version: string
        }
        Update: {
          algorithm?: string
          created_at?: string
          framework?: string
          is_active?: boolean
          model_id?: string
          model_name?: string
          model_type?: Database["public"]["Enums"]["model_type"]
          parameters?: Json
          version?: string
        }
        Relationships: []
      }
      content_metadata: {
        Row: {
          author: string | null
          content_id: string
          created_at: string
          engagement_count: number
          location: string | null
          metadata_id: string
          raw_payload: Json
          topic: string | null
        }
        Insert: {
          author?: string | null
          content_id: string
          created_at?: string
          engagement_count?: number
          location?: string | null
          metadata_id?: string
          raw_payload?: Json
          topic?: string | null
        }
        Update: {
          author?: string | null
          content_id?: string
          created_at?: string
          engagement_count?: number
          location?: string | null
          metadata_id?: string
          raw_payload?: Json
          topic?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "content_metadata_content_id_fkey"
            columns: ["content_id"]
            isOneToOne: true
            referencedRelation: "digital_content_master"
            referencedColumns: ["content_id"]
          },
        ]
      }
      cultural_knowledge_node: {
        Row: {
          created_at: string
          description: string | null
          entity_name: string
          entity_type: Database["public"]["Enums"]["entity_type"]
          first_seen_date: string
          importance_score: number
          last_seen_date: string
          mention_count: number
          node_id: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          description?: string | null
          entity_name: string
          entity_type: Database["public"]["Enums"]["entity_type"]
          first_seen_date?: string
          importance_score?: number
          last_seen_date?: string
          mention_count?: number
          node_id?: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          description?: string | null
          entity_name?: string
          entity_type?: Database["public"]["Enums"]["entity_type"]
          first_seen_date?: string
          importance_score?: number
          last_seen_date?: string
          mention_count?: number
          node_id?: string
          updated_at?: string
        }
        Relationships: []
      }
      data_source_master: {
        Row: {
          created_at: string
          endpoint: string
          language: string
          region: string | null
          reliability_score: number
          source_id: string
          source_name: string
          source_type: Database["public"]["Enums"]["source_type"]
          status: Database["public"]["Enums"]["source_status"]
          updated_at: string
        }
        Insert: {
          created_at?: string
          endpoint: string
          language?: string
          region?: string | null
          reliability_score?: number
          source_id?: string
          source_name: string
          source_type: Database["public"]["Enums"]["source_type"]
          status?: Database["public"]["Enums"]["source_status"]
          updated_at?: string
        }
        Update: {
          created_at?: string
          endpoint?: string
          language?: string
          region?: string | null
          reliability_score?: number
          source_id?: string
          source_name?: string
          source_type?: Database["public"]["Enums"]["source_type"]
          status?: Database["public"]["Enums"]["source_status"]
          updated_at?: string
        }
        Relationships: []
      }
      digital_content_master: {
        Row: {
          author_type: Database["public"]["Enums"]["author_type"]
          collected_at: string
          content_hash: string
          content_id: string
          content_text: string
          content_type: Database["public"]["Enums"]["content_type"]
          language: string
          processed_at: string | null
          publish_date: string
          source_id: string
          source_url: string | null
        }
        Insert: {
          author_type?: Database["public"]["Enums"]["author_type"]
          collected_at?: string
          content_hash: string
          content_id?: string
          content_text: string
          content_type: Database["public"]["Enums"]["content_type"]
          language?: string
          processed_at?: string | null
          publish_date: string
          source_id: string
          source_url?: string | null
        }
        Update: {
          author_type?: Database["public"]["Enums"]["author_type"]
          collected_at?: string
          content_hash?: string
          content_id?: string
          content_text?: string
          content_type?: Database["public"]["Enums"]["content_type"]
          language?: string
          processed_at?: string | null
          publish_date?: string
          source_id?: string
          source_url?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "digital_content_master_source_id_fkey"
            columns: ["source_id"]
            isOneToOne: false
            referencedRelation: "data_source_master"
            referencedColumns: ["source_id"]
          },
        ]
      }
      digital_ethnography_analytics: {
        Row: {
          analysis_date: string
          analytics_id: string
          created_at: string
          dimension: string | null
          dimension_value: string | null
          metric_name: string
          metric_value: number
          sample_size: number
        }
        Insert: {
          analysis_date?: string
          analytics_id?: string
          created_at?: string
          dimension?: string | null
          dimension_value?: string | null
          metric_name: string
          metric_value: number
          sample_size?: number
        }
        Update: {
          analysis_date?: string
          analytics_id?: string
          created_at?: string
          dimension?: string | null
          dimension_value?: string | null
          metric_name?: string
          metric_value?: number
          sample_size?: number
        }
        Relationships: []
      }
      embedding_store: {
        Row: {
          content_id: string | null
          created_date: string
          embedding_id: string
          model_name: string
          term: string | null
          vector_data: string
          window_start: string | null
        }
        Insert: {
          content_id?: string | null
          created_date?: string
          embedding_id?: string
          model_name: string
          term?: string | null
          vector_data: string
          window_start?: string | null
        }
        Update: {
          content_id?: string | null
          created_date?: string
          embedding_id?: string
          model_name?: string
          term?: string | null
          vector_data?: string
          window_start?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "embedding_store_content_id_fkey"
            columns: ["content_id"]
            isOneToOne: false
            referencedRelation: "digital_content_master"
            referencedColumns: ["content_id"]
          },
        ]
      }
      grassroot_lexicon_master: {
        Row: {
          adopted_by_state_on: string | null
          created_at: string
          first_detected_date: string
          language: string
          last_seen_date: string
          lexicon_id: string
          occurrence_count: number
          popularity_score: number
          region: string | null
          term: string
          updated_at: string
        }
        Insert: {
          adopted_by_state_on?: string | null
          created_at?: string
          first_detected_date?: string
          language?: string
          last_seen_date?: string
          lexicon_id?: string
          occurrence_count?: number
          popularity_score?: number
          region?: string | null
          term: string
          updated_at?: string
        }
        Update: {
          adopted_by_state_on?: string | null
          created_at?: string
          first_detected_date?: string
          language?: string
          last_seen_date?: string
          lexicon_id?: string
          occurrence_count?: number
          popularity_score?: number
          region?: string | null
          term?: string
          updated_at?: string
        }
        Relationships: []
      }
      hypothesis_run: {
        Row: {
          correlation: number
          hypothesis_id: string
          p_value: number | null
          ran_at: string
          run_by: string | null
          run_id: string
          sample_size: number
          window_end: string
          window_start: string
        }
        Insert: {
          correlation: number
          hypothesis_id: string
          p_value?: number | null
          ran_at?: string
          run_by?: string | null
          run_id?: string
          sample_size: number
          window_end: string
          window_start: string
        }
        Update: {
          correlation?: number
          hypothesis_id?: string
          p_value?: number | null
          ran_at?: string
          run_by?: string | null
          run_id?: string
          sample_size?: number
          window_end?: string
          window_start?: string
        }
        Relationships: [
          {
            foreignKeyName: "hypothesis_run_hypothesis_id_fkey"
            columns: ["hypothesis_id"]
            isOneToOne: false
            referencedRelation: "research_hypothesis"
            referencedColumns: ["hypothesis_id"]
          },
          {
            foreignKeyName: "hypothesis_run_run_by_fkey"
            columns: ["run_by"]
            isOneToOne: false
            referencedRelation: "researcher_master"
            referencedColumns: ["researcher_id"]
          },
        ]
      }
      ingestion_queue: {
        Row: {
          attempts: number
          available_at: string
          completed_at: string | null
          enqueued_at: string
          last_error: string | null
          locked_until: string | null
          max_attempts: number
          message_id: number
          payload: Json
          source_id: string | null
          status: Database["public"]["Enums"]["stream_status"]
          topic: string
        }
        Insert: {
          attempts?: number
          available_at?: string
          completed_at?: string | null
          enqueued_at?: string
          last_error?: string | null
          locked_until?: string | null
          max_attempts?: number
          message_id?: number
          payload: Json
          source_id?: string | null
          status?: Database["public"]["Enums"]["stream_status"]
          topic: string
        }
        Update: {
          attempts?: number
          available_at?: string
          completed_at?: string | null
          enqueued_at?: string
          last_error?: string | null
          locked_until?: string | null
          max_attempts?: number
          message_id?: number
          payload?: Json
          source_id?: string | null
          status?: Database["public"]["Enums"]["stream_status"]
          topic?: string
        }
        Relationships: [
          {
            foreignKeyName: "ingestion_queue_source_id_fkey"
            columns: ["source_id"]
            isOneToOne: false
            referencedRelation: "data_source_master"
            referencedColumns: ["source_id"]
          },
        ]
      }
      knowledge_relationship: {
        Row: {
          confidence: number
          created_at: string
          evidence_count: number
          grassroots_evidence: number
          relationship_id: string
          relationship_type: Database["public"]["Enums"]["relationship_type"]
          source_node: string
          state_evidence: number
          target_node: string
          updated_at: string
        }
        Insert: {
          confidence?: number
          created_at?: string
          evidence_count?: number
          grassroots_evidence?: number
          relationship_id?: string
          relationship_type: Database["public"]["Enums"]["relationship_type"]
          source_node: string
          state_evidence?: number
          target_node: string
          updated_at?: string
        }
        Update: {
          confidence?: number
          created_at?: string
          evidence_count?: number
          grassroots_evidence?: number
          relationship_id?: string
          relationship_type?: Database["public"]["Enums"]["relationship_type"]
          source_node?: string
          state_evidence?: number
          target_node?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "knowledge_relationship_source_node_fkey"
            columns: ["source_node"]
            isOneToOne: false
            referencedRelation: "cultural_knowledge_node"
            referencedColumns: ["node_id"]
          },
          {
            foreignKeyName: "knowledge_relationship_source_node_fkey"
            columns: ["source_node"]
            isOneToOne: false
            referencedRelation: "v_knowledge_graph_edges"
            referencedColumns: ["source_id"]
          },
          {
            foreignKeyName: "knowledge_relationship_source_node_fkey"
            columns: ["source_node"]
            isOneToOne: false
            referencedRelation: "v_knowledge_graph_edges"
            referencedColumns: ["target_id"]
          },
          {
            foreignKeyName: "knowledge_relationship_target_node_fkey"
            columns: ["target_node"]
            isOneToOne: false
            referencedRelation: "cultural_knowledge_node"
            referencedColumns: ["node_id"]
          },
          {
            foreignKeyName: "knowledge_relationship_target_node_fkey"
            columns: ["target_node"]
            isOneToOne: false
            referencedRelation: "v_knowledge_graph_edges"
            referencedColumns: ["source_id"]
          },
          {
            foreignKeyName: "knowledge_relationship_target_node_fkey"
            columns: ["target_node"]
            isOneToOne: false
            referencedRelation: "v_knowledge_graph_edges"
            referencedColumns: ["target_id"]
          },
        ]
      }
      lexicon_evolution_history: {
        Row: {
          created_at: string
          current_collocates: string[]
          current_meaning: string | null
          detection_date: string
          evolution_id: string
          lexicon_id: string
          previous_collocates: string[]
          previous_meaning: string | null
          semantic_shift_score: number
        }
        Insert: {
          created_at?: string
          current_collocates?: string[]
          current_meaning?: string | null
          detection_date?: string
          evolution_id?: string
          lexicon_id: string
          previous_collocates?: string[]
          previous_meaning?: string | null
          semantic_shift_score?: number
        }
        Update: {
          created_at?: string
          current_collocates?: string[]
          current_meaning?: string | null
          detection_date?: string
          evolution_id?: string
          lexicon_id?: string
          previous_collocates?: string[]
          previous_meaning?: string | null
          semantic_shift_score?: number
        }
        Relationships: [
          {
            foreignKeyName: "lexicon_evolution_history_lexicon_id_fkey"
            columns: ["lexicon_id"]
            isOneToOne: false
            referencedRelation: "grassroot_lexicon_master"
            referencedColumns: ["lexicon_id"]
          },
        ]
      }
      nlp_processing_result: {
        Row: {
          content_id: string
          extracted_entities: Json
          keywords: string[]
          model_id: string
          nlp_result_id: string
          processing_date: string
          sentiment_score: number | null
          token_count: number
          topic_confidence: number | null
          topic_id: string | null
        }
        Insert: {
          content_id: string
          extracted_entities?: Json
          keywords?: string[]
          model_id: string
          nlp_result_id?: string
          processing_date?: string
          sentiment_score?: number | null
          token_count?: number
          topic_confidence?: number | null
          topic_id?: string | null
        }
        Update: {
          content_id?: string
          extracted_entities?: Json
          keywords?: string[]
          model_id?: string
          nlp_result_id?: string
          processing_date?: string
          sentiment_score?: number | null
          token_count?: number
          topic_confidence?: number | null
          topic_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "nlp_processing_result_content_id_fkey"
            columns: ["content_id"]
            isOneToOne: false
            referencedRelation: "digital_content_master"
            referencedColumns: ["content_id"]
          },
          {
            foreignKeyName: "nlp_processing_result_model_id_fkey"
            columns: ["model_id"]
            isOneToOne: false
            referencedRelation: "ai_model_master"
            referencedColumns: ["model_id"]
          },
          {
            foreignKeyName: "nlp_result_topic_fk"
            columns: ["topic_id"]
            isOneToOne: false
            referencedRelation: "topic_master"
            referencedColumns: ["topic_id"]
          },
          {
            foreignKeyName: "nlp_result_topic_fk"
            columns: ["topic_id"]
            isOneToOne: false
            referencedRelation: "v_topic_evolution"
            referencedColumns: ["topic_id"]
          },
        ]
      }
      real_time_alert: {
        Row: {
          acknowledged_at: string | null
          acknowledged_by: string | null
          alert_id: string
          description: string
          generated_date: string
          metric_value: number | null
          severity: Database["public"]["Enums"]["alert_severity"]
          source_id: string | null
          subject_term: string | null
          title: string
          topic_id: string | null
          trigger_type: Database["public"]["Enums"]["alert_trigger"]
        }
        Insert: {
          acknowledged_at?: string | null
          acknowledged_by?: string | null
          alert_id?: string
          description: string
          generated_date?: string
          metric_value?: number | null
          severity?: Database["public"]["Enums"]["alert_severity"]
          source_id?: string | null
          subject_term?: string | null
          title: string
          topic_id?: string | null
          trigger_type: Database["public"]["Enums"]["alert_trigger"]
        }
        Update: {
          acknowledged_at?: string | null
          acknowledged_by?: string | null
          alert_id?: string
          description?: string
          generated_date?: string
          metric_value?: number | null
          severity?: Database["public"]["Enums"]["alert_severity"]
          source_id?: string | null
          subject_term?: string | null
          title?: string
          topic_id?: string | null
          trigger_type?: Database["public"]["Enums"]["alert_trigger"]
        }
        Relationships: [
          {
            foreignKeyName: "alert_acknowledged_by_fk"
            columns: ["acknowledged_by"]
            isOneToOne: false
            referencedRelation: "researcher_master"
            referencedColumns: ["researcher_id"]
          },
          {
            foreignKeyName: "real_time_alert_source_id_fkey"
            columns: ["source_id"]
            isOneToOne: false
            referencedRelation: "data_source_master"
            referencedColumns: ["source_id"]
          },
          {
            foreignKeyName: "real_time_alert_topic_id_fkey"
            columns: ["topic_id"]
            isOneToOne: false
            referencedRelation: "topic_master"
            referencedColumns: ["topic_id"]
          },
          {
            foreignKeyName: "real_time_alert_topic_id_fkey"
            columns: ["topic_id"]
            isOneToOne: false
            referencedRelation: "v_topic_evolution"
            referencedColumns: ["topic_id"]
          },
        ]
      }
      research_audit_log: {
        Row: {
          action: string
          audit_id: number
          detail: Json
          entity_id: string | null
          entity_table: string
          occurred_at: string
          researcher_id: string | null
        }
        Insert: {
          action: string
          audit_id?: number
          detail?: Json
          entity_id?: string | null
          entity_table: string
          occurred_at?: string
          researcher_id?: string | null
        }
        Update: {
          action?: string
          audit_id?: number
          detail?: Json
          entity_id?: string | null
          entity_table?: string
          occurred_at?: string
          researcher_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "research_audit_log_researcher_id_fkey"
            columns: ["researcher_id"]
            isOneToOne: false
            referencedRelation: "researcher_master"
            referencedColumns: ["researcher_id"]
          },
        ]
      }
      research_hypothesis: {
        Row: {
          created_at: string
          hypothesis_id: string
          lag_days: number
          metric_a: string
          metric_b: string
          notes: string | null
          researcher_id: string | null
          statement: string
        }
        Insert: {
          created_at?: string
          hypothesis_id?: string
          lag_days?: number
          metric_a: string
          metric_b: string
          notes?: string | null
          researcher_id?: string | null
          statement: string
        }
        Update: {
          created_at?: string
          hypothesis_id?: string
          lag_days?: number
          metric_a?: string
          metric_b?: string
          notes?: string | null
          researcher_id?: string | null
          statement?: string
        }
        Relationships: [
          {
            foreignKeyName: "research_hypothesis_researcher_id_fkey"
            columns: ["researcher_id"]
            isOneToOne: false
            referencedRelation: "researcher_master"
            referencedColumns: ["researcher_id"]
          },
        ]
      }
      researcher_master: {
        Row: {
          auth_user_id: string | null
          created_at: string
          email: string
          institution: string
          is_active: boolean
          name: string
          research_area: string | null
          researcher_id: string
          role: string
        }
        Insert: {
          auth_user_id?: string | null
          created_at?: string
          email: string
          institution: string
          is_active?: boolean
          name: string
          research_area?: string | null
          researcher_id?: string
          role?: string
        }
        Update: {
          auth_user_id?: string | null
          created_at?: string
          email?: string
          institution?: string
          is_active?: boolean
          name?: string
          research_area?: string | null
          researcher_id?: string
          role?: string
        }
        Relationships: []
      }
      semantic_shift_analysis: {
        Row: {
          baseline_occurrences: number
          baseline_window_end: string
          baseline_window_start: string
          created_at: string
          current_occurrences: number
          current_window_end: string
          current_window_start: string
          detection_date: string
          model_id: string | null
          new_context: string | null
          noise_floor: number | null
          excess_score: number | null
          original_context: string | null
          shift_id: string
          shift_score: number
          term: string
          validated_at: string | null
          validated_by: string | null
        }
        Insert: {
          baseline_occurrences?: number
          baseline_window_end: string
          baseline_window_start: string
          created_at?: string
          current_occurrences?: number
          current_window_end: string
          current_window_start: string
          detection_date?: string
          model_id?: string | null
          new_context?: string | null
          noise_floor?: number | null
          excess_score?: number | null
          original_context?: string | null
          shift_id?: string
          shift_score?: number
          term: string
          validated_at?: string | null
          validated_by?: string | null
        }
        Update: {
          baseline_occurrences?: number
          baseline_window_end?: string
          baseline_window_start?: string
          created_at?: string
          current_occurrences?: number
          current_window_end?: string
          current_window_start?: string
          detection_date?: string
          model_id?: string | null
          new_context?: string | null
          noise_floor?: number | null
          excess_score?: number | null
          original_context?: string | null
          shift_id?: string
          shift_score?: number
          term?: string
          validated_at?: string | null
          validated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "semantic_shift_analysis_model_id_fkey"
            columns: ["model_id"]
            isOneToOne: false
            referencedRelation: "ai_model_master"
            referencedColumns: ["model_id"]
          },
          {
            foreignKeyName: "semantic_shift_validated_by_fk"
            columns: ["validated_by"]
            isOneToOne: false
            referencedRelation: "researcher_master"
            referencedColumns: ["researcher_id"]
          },
        ]
      }
      source_configuration: {
        Row: {
          api_type: string
          authentication_method: string
          collect_urls: string[]
          collection_cursor: Json
          collection_frequency: number
          configuration_id: string
          created_at: string
          data_format: string
          dataset_id: string | null
          discover_keywords: string[]
          is_enabled: boolean
          last_collected_at: string | null
          limit_per_input: number
          next_due_at: string
          source_id: string
          unlocker_zone: string | null
          updated_at: string
        }
        Insert: {
          api_type?: string
          authentication_method?: string
          collect_urls?: string[]
          collection_cursor?: Json
          collection_frequency?: number
          configuration_id?: string
          created_at?: string
          data_format?: string
          dataset_id?: string | null
          discover_keywords?: string[]
          is_enabled?: boolean
          last_collected_at?: string | null
          limit_per_input?: number
          next_due_at?: string
          source_id: string
          unlocker_zone?: string | null
          updated_at?: string
        }
        Update: {
          api_type?: string
          authentication_method?: string
          collect_urls?: string[]
          collection_cursor?: Json
          collection_frequency?: number
          configuration_id?: string
          created_at?: string
          data_format?: string
          dataset_id?: string | null
          discover_keywords?: string[]
          is_enabled?: boolean
          last_collected_at?: string | null
          limit_per_input?: number
          next_due_at?: string
          source_id?: string
          unlocker_zone?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "source_configuration_source_id_fkey"
            columns: ["source_id"]
            isOneToOne: true
            referencedRelation: "data_source_master"
            referencedColumns: ["source_id"]
          },
        ]
      }
      state_communication_master: {
        Row: {
          communication_date: string
          communication_id: string
          communication_type: Database["public"]["Enums"]["communication_type"]
          content_id: string
          created_at: string
          government_department: string
          policy_area: string
        }
        Insert: {
          communication_date: string
          communication_id?: string
          communication_type: Database["public"]["Enums"]["communication_type"]
          content_id: string
          created_at?: string
          government_department: string
          policy_area: string
        }
        Update: {
          communication_date?: string
          communication_id?: string
          communication_type?: Database["public"]["Enums"]["communication_type"]
          content_id?: string
          created_at?: string
          government_department?: string
          policy_area?: string
        }
        Relationships: [
          {
            foreignKeyName: "state_communication_master_content_id_fkey"
            columns: ["content_id"]
            isOneToOne: true
            referencedRelation: "digital_content_master"
            referencedColumns: ["content_id"]
          },
        ]
      }
      state_rhetoric_pattern: {
        Row: {
          communication_id: string
          created_at: string
          frequency: number
          keyword: string
          pattern_id: string
          sentiment: number
          tfidf_weight: number
          theme: string | null
        }
        Insert: {
          communication_id: string
          created_at?: string
          frequency?: number
          keyword: string
          pattern_id?: string
          sentiment?: number
          tfidf_weight?: number
          theme?: string | null
        }
        Update: {
          communication_id?: string
          created_at?: string
          frequency?: number
          keyword?: string
          pattern_id?: string
          sentiment?: number
          tfidf_weight?: number
          theme?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "state_rhetoric_pattern_communication_id_fkey"
            columns: ["communication_id"]
            isOneToOne: false
            referencedRelation: "state_communication_master"
            referencedColumns: ["communication_id"]
          },
        ]
      }
      stream_processing_log: {
        Row: {
          finished_at: string | null
          message: string | null
          processing_time: number
          records_failed: number
          records_processed: number
          source_id: string | null
          stage: string
          started_at: string
          status: Database["public"]["Enums"]["stream_status"]
          stream_id: string
        }
        Insert: {
          finished_at?: string | null
          message?: string | null
          processing_time?: number
          records_failed?: number
          records_processed?: number
          source_id?: string | null
          stage: string
          started_at?: string
          status?: Database["public"]["Enums"]["stream_status"]
          stream_id?: string
        }
        Update: {
          finished_at?: string | null
          message?: string | null
          processing_time?: number
          records_failed?: number
          records_processed?: number
          source_id?: string | null
          stage?: string
          started_at?: string
          status?: Database["public"]["Enums"]["stream_status"]
          stream_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "stream_processing_log_source_id_fkey"
            columns: ["source_id"]
            isOneToOne: false
            referencedRelation: "data_source_master"
            referencedColumns: ["source_id"]
          },
        ]
      }
      topic_evolution_timeline: {
        Row: {
          created_at: string
          frequency: number
          grassroots_frequency: number
          growth_rate: number
          sentiment_trend: number
          state_frequency: number
          time_period: string
          timeline_id: string
          topic_id: string
        }
        Insert: {
          created_at?: string
          frequency?: number
          grassroots_frequency?: number
          growth_rate?: number
          sentiment_trend?: number
          state_frequency?: number
          time_period: string
          timeline_id?: string
          topic_id: string
        }
        Update: {
          created_at?: string
          frequency?: number
          grassroots_frequency?: number
          growth_rate?: number
          sentiment_trend?: number
          state_frequency?: number
          time_period?: string
          timeline_id?: string
          topic_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "topic_evolution_timeline_topic_id_fkey"
            columns: ["topic_id"]
            isOneToOne: false
            referencedRelation: "topic_master"
            referencedColumns: ["topic_id"]
          },
          {
            foreignKeyName: "topic_evolution_timeline_topic_id_fkey"
            columns: ["topic_id"]
            isOneToOne: false
            referencedRelation: "v_topic_evolution"
            referencedColumns: ["topic_id"]
          },
        ]
      }
      topic_master: {
        Row: {
          category: string | null
          coherence: number | null
          created_at: string
          created_date: string
          description: string | null
          retired_at: string | null
          top_terms: Json
          topic_id: string
          topic_name: string
          updated_at: string
        }
        Insert: {
          category?: string | null
          coherence?: number | null
          created_at?: string
          created_date?: string
          description?: string | null
          retired_at?: string | null
          top_terms?: Json
          topic_id?: string
          topic_name: string
          updated_at?: string
        }
        Update: {
          category?: string | null
          coherence?: number | null
          created_at?: string
          created_date?: string
          description?: string | null
          retired_at?: string | null
          top_terms?: Json
          topic_id?: string
          topic_name?: string
          updated_at?: string
        }
        Relationships: []
      }
    }
    Views: {
      v_dashboard_kpi: {
        Row: {
          active_topics: number | null
          corpus_size: number | null
          lexicon_shifts_today: number | null
          live_sources: number | null
          messages_per_minute: number | null
          open_alerts: number | null
          pending_documents: number | null
        }
        Relationships: []
      }
      v_knowledge_graph_edges: {
        Row: {
          confidence: number | null
          evidence_count: number | null
          grassroots_evidence: number | null
          register: string | null
          relationship_id: string | null
          relationship_type:
            | Database["public"]["Enums"]["relationship_type"]
            | null
          source_id: string | null
          source_importance: number | null
          source_name: string | null
          source_type: Database["public"]["Enums"]["entity_type"] | null
          state_evidence: number | null
          target_id: string | null
          target_importance: number | null
          target_name: string | null
          target_type: Database["public"]["Enums"]["entity_type"] | null
        }
        Relationships: []
      }
      v_live_stream: {
        Row: {
          finished_at: string | null
          message: string | null
          processing_time: number | null
          records_failed: number | null
          records_processed: number | null
          source_name: string | null
          source_type: Database["public"]["Enums"]["source_type"] | null
          stage: string | null
          started_at: string | null
          status: Database["public"]["Enums"]["stream_status"] | null
          stream_id: string | null
        }
        Relationships: []
      }
      v_semantic_drift: {
        Row: {
          baseline_occurrences: number | null
          current_occurrences: number | null
          detection_date: string | null
          evidence_strength: string | null
          is_validated: boolean | null
          new_context: string | null
          original_context: string | null
          popularity_score: number | null
          region: string | null
          shift_id: string | null
          shift_score: number | null
          term: string | null
          validated_by_name: string | null
        }
        Relationships: []
      }
      v_topic_evolution: {
        Row: {
          category: string | null
          coherence: number | null
          frequency: number | null
          grassroots_frequency: number | null
          growth_rate: number | null
          register_balance: number | null
          sentiment_trend: number | null
          state_frequency: number | null
          time_period: string | null
          top_terms: Json | null
          topic_id: string | null
          topic_name: string | null
        }
        Relationships: []
      }
    }
    Functions: {
      complete_ingestion_message: {
        Args: { p_error?: string; p_message_id: number; p_succeeded: boolean }
        Returns: undefined
      }
      current_researcher_id: { Args: never; Returns: string }
      dequeue_ingestion_batch: {
        Args: {
          p_batch_size?: number
          p_lease_seconds?: number
          p_topic: string
        }
        Returns: {
          attempts: number
          available_at: string
          completed_at: string | null
          enqueued_at: string
          last_error: string | null
          locked_until: string | null
          max_attempts: number
          message_id: number
          payload: Json
          source_id: string | null
          status: Database["public"]["Enums"]["stream_status"]
          topic: string
        }[]
        SetofOptions: {
          from: "*"
          to: "ingestion_queue"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      is_admin: { Args: never; Returns: boolean }
      is_researcher: { Args: never; Returns: boolean }
      knowledge_graph_neighbourhood: {
        Args: { max_depth?: number; min_confidence?: number; root_id: string }
        Returns: {
          depth: number
          entity_name: string
          entity_type: Database["public"]["Enums"]["entity_type"]
          importance_score: number
          node_id: string
          path: string[]
        }[]
      }
      narrative_gap_terms: {
        Args: {
          p_limit?: number
          p_min_occurrences?: number
          p_window_end: string
          p_window_start: string
        }
        Returns: {
          gap: number
          grassroots_count: number
          grassroots_weight: number
          state_count: number
          state_weight: number
          term: string
        }[]
      }
      search_corpus: {
        Args: { p_limit?: number; p_query: string }
        Returns: {
          author_type: Database["public"]["Enums"]["author_type"]
          content_id: string
          content_text: string
          content_type: Database["public"]["Enums"]["content_type"]
          publish_date: string
          rank: number
          source_name: string
          source_url: string
        }[]
      }
    }
    Enums: {
      alert_severity: "info" | "low" | "medium" | "high" | "critical"
      alert_trigger:
        | "sentiment_swing"
        | "emerging_terminology"
        | "topic_explosion"
        | "semantic_drift"
        | "narrative_divergence"
        | "source_failure"
      author_type: "state" | "press" | "grassroots" | "unknown"
      communication_type:
        | "policy_speech"
        | "announcement"
        | "press_release"
        | "circular"
        | "interview"
      content_type:
        | "speech"
        | "post"
        | "article"
        | "public_comment"
        | "policy_document"
      entity_type:
        | "policy"
        | "community"
        | "region"
        | "movement"
        | "concept"
        | "institution"
      model_type:
        | "topic_model"
        | "sentiment_model"
        | "embedding_model"
        | "semantic_shift_model"
        | "entity_model"
      relationship_type:
        | "supports"
        | "opposes"
        | "related_to"
        | "emerged_from"
        | "responds_to"
      source_status: "active" | "paused" | "error" | "archived"
      source_type:
        | "government"
        | "news_media"
        | "social_media"
        | "community_forum"
      stream_status: "queued" | "running" | "succeeded" | "failed" | "skipped"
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
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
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
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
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
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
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
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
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
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  graphql_public: {
    Enums: {},
  },
  public: {
    Enums: {
      alert_severity: ["info", "low", "medium", "high", "critical"],
      alert_trigger: [
        "sentiment_swing",
        "emerging_terminology",
        "topic_explosion",
        "semantic_drift",
        "narrative_divergence",
        "source_failure",
      ],
      author_type: ["state", "press", "grassroots", "unknown"],
      communication_type: [
        "policy_speech",
        "announcement",
        "press_release",
        "circular",
        "interview",
      ],
      content_type: [
        "speech",
        "post",
        "article",
        "public_comment",
        "policy_document",
      ],
      entity_type: [
        "policy",
        "community",
        "region",
        "movement",
        "concept",
        "institution",
      ],
      model_type: [
        "topic_model",
        "sentiment_model",
        "embedding_model",
        "semantic_shift_model",
        "entity_model",
      ],
      relationship_type: [
        "supports",
        "opposes",
        "related_to",
        "emerged_from",
        "responds_to",
      ],
      source_status: ["active", "paused", "error", "archived"],
      source_type: [
        "government",
        "news_media",
        "social_media",
        "community_forum",
      ],
      stream_status: ["queued", "running", "succeeded", "failed", "skipped"],
    },
  },
} as const

