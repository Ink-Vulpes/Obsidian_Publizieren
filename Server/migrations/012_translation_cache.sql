-- Machine translations of rendered notes (LibreTranslate), reused until they expire.
-- cache_key = SHA-256 over source language, target language and the source HTML,
-- so an edited note is translated again automatically.
CREATE TABLE IF NOT EXISTS translation_cache (
    cache_key   CHAR(64)    NOT NULL PRIMARY KEY,
    target_lang VARCHAR(16) NOT NULL,
    payload     MEDIUMTEXT  NOT NULL,
    created_at  DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_translation_created (created_at)
)
