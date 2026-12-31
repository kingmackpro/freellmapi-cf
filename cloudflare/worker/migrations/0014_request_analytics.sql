CREATE TABLE IF NOT EXISTS requests (id INTEGER PRIMARY KEY AUTOINCREMENT,key_id INTEGER,platform TEXT NOT NULL,model_id TEXT NOT NULL,requested_model TEXT,request_type TEXT NOT NULL DEFAULT 'chat',status TEXT NOT NULL CHECK(status IN ('success','error','canceled')),input_tokens INTEGER NOT NULL DEFAULT 0,output_tokens INTEGER NOT NULL DEFAULT 0,latency_ms INTEGER,error TEXT,created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_requests_created_at ON requests(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_requests_status_created_at ON requests(status,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_requests_key_created_at ON requests(key_id,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_requests_platform_created_at ON requests(platform,created_at DESC);
