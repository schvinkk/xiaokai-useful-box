-- Add covering indexes for foreign keys flagged by Supabase's performance advisor.
-- These indexes improve joins and parent-row updates/deletes; no data is changed.
CREATE INDEX IF NOT EXISTS idx_llm_invite_codes_used_by_fk ON public.llm_invite_codes (used_by);
CREATE INDEX IF NOT EXISTS idx_llm_invite_redemptions_code_id_fk ON public.llm_invite_redemptions (code_id);
CREATE INDEX IF NOT EXISTS idx_llm_usage_logs_api_key_id_fk ON public.llm_usage_logs (api_key_id);
CREATE INDEX IF NOT EXISTS idx_mf_calendar_entries_account_draft_fk ON public.mf_calendar_entries (account_id, draft_id);
CREATE INDEX IF NOT EXISTS idx_mf_calendar_entries_account_topic_fk ON public.mf_calendar_entries (account_id, topic_id);
CREATE INDEX IF NOT EXISTS idx_mf_content_items_account_primary_source_fk ON public.mf_content_items (account_id, primary_source_id);
CREATE INDEX IF NOT EXISTS idx_mf_drafts_account_topic_fk ON public.mf_drafts (account_id, topic_id);
CREATE INDEX IF NOT EXISTS idx_mf_drafts_account_research_fk ON public.mf_drafts (account_id, research_analysis_id);
CREATE INDEX IF NOT EXISTS idx_mf_oauth_transactions_account_fk ON public.mf_oauth_transactions (account_id);
CREATE INDEX IF NOT EXISTS idx_mf_publication_submissions_account_connected_fk ON public.mf_publication_submissions (account_id, connected_account_id);
CREATE INDEX IF NOT EXISTS idx_mf_topic_evidence_account_content_fk ON public.mf_topic_evidence (account_id, content_item_id);
CREATE INDEX IF NOT EXISTS idx_moment_comments_moment_fk ON public.moment_comments (moment_id);
CREATE INDEX IF NOT EXISTS idx_moment_comments_user_fk ON public.moment_comments (user_id);
CREATE INDEX IF NOT EXISTS idx_moment_likes_user_fk ON public.moment_likes (user_id);
CREATE INDEX IF NOT EXISTS idx_moments_author_fk ON public.moments (author_id);
CREATE INDEX IF NOT EXISTS idx_post_acceptances_accepter_fk ON public.post_acceptances (accepter_id);
CREATE INDEX IF NOT EXISTS idx_promo_items_region_fk ON public.promo_items (region_id);
CREATE INDEX IF NOT EXISTS idx_redeem_code_batch_fk ON public.redeem_code (batch_id);
CREATE INDEX IF NOT EXISTS idx_tips_tip_item_fk ON public.tips (tip_item_id);
