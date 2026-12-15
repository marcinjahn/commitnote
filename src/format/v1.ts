export const FORMAT_VERSION = 1;
export const APP_ID = "commitnote";
export const MAIN_BRANCH = "main";

export const REPO_CONFIG_DIR = ".commitnote";
export const REPO_CONFIG_PATH = ".commitnote/config.json";
export const FOLDER_MARKER = ".keep";
export const TRASH_DIR = ".commitnote/trash";
export const ORDER_PATH = ".commitnote/order";
export const TAGS_PATH = ".commitnote/tags";
export const SHARES_PATH = ".commitnote/shares";
export const IMAGES_DIR = ".commitnote/images";
export const IMAGE_INDEX_PATH = ".commitnote/image-index";
export const TRASH_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export const CIPHER_ID = "AES-256-GCM";
export const NAME_SCHEME_ID = "AES-256-GCM-SIV-HMAC-SHA256/base64url";
export const KDF_ALGORITHM = "argon2id";

export const NOTE_AAD = "commitnote note v1";
export const IMAGE_AAD_PREFIX = "commitnote image v1\n";
export const IMAGE_ENVELOPE_MAGIC = Uint8Array.of(0x43, 0x4e, 0x49, 0x01);
export const DEVICE_AAD = "commitnote device v1";
export const NAME_AAD = "commitnote name v1";
export const KEY_CHECK_MESSAGE = "commitnote key check v1";
export const AUTH_TOKEN_MESSAGE = "commitnote v1 auth token";
export const NOTE_PREFIX = "v1:";

export const MAX_NAME_BYTES = 150;

export const HKDF_INFO = {
  contentKey: "commitnote v1 content key",
  nameKey: "commitnote v1 name key",
  nameIvKey: "commitnote v1 name iv key",
  keyCheckKey: "commitnote v1 key check key",
  authKey: "commitnote v1 auth key",
} as const;

export const KDF_DEFAULTS = {
  memoryKiB: 65536,
  iterations: 3,
  parallelism: 1,
} as const;

export const KDF_LIMITS = {
  minMemoryKiB: 65536,
  maxMemoryKiB: 1048576,
  minIterations: 3,
  maxIterations: 10,
  minParallelism: 1,
  saltBytes: 16,
} as const;

export const SAVE_SUBJECT = "commitnote: save";
export const INITIALIZE_SUBJECT = "commitnote: initialize";
export const CHANGE_PASSPHRASE_SUBJECT = "commitnote: change passphrase";
export const UNDO_OUTDATED_SAVE_SUBJECT = "commitnote: undo save with outdated passphrase";

export const TRAILER = {
  format: "Commitnote-Format",
  create: "Commitnote-Create",
  update: "Commitnote-Update",
  delete: "Commitnote-Delete",
  rename: "Commitnote-Rename",
  trash: "Commitnote-Trash",
  restore: "Commitnote-Restore",
  purge: "Commitnote-Purge",
  order: "Commitnote-Order",
  settings: "Commitnote-Settings",
  share: "Commitnote-Share",
  device: "Commitnote-Device",
} as const;
