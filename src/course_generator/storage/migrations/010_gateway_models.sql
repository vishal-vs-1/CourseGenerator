-- Gateway model catalog as persisted truth: the settings dropdown and model
-- validation read this table instead of refetching GET /v1/models. The app
-- reconciles it at startup and on demand (insert new ids, delete removed
-- ones); a failed fetch never touches it.
CREATE TABLE gateway_models (
  id TEXT PRIMARY KEY,
  item_json TEXT NOT NULL DEFAULT '{}',
  fetched_at TEXT NOT NULL
);
