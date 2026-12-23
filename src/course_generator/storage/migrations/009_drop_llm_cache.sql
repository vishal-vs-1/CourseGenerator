-- The prompt-hash LLM response cache is gone: every gateway call goes live,
-- so a stale cached answer can never surface as current output.
DROP TABLE IF EXISTS llm_cache;
