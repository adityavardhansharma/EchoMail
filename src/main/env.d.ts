interface ImportMetaEnv {
  readonly MAIN_VITE_RESEND_OAUTH_CLIENT_ID?: string;
  readonly MAIN_VITE_STORAGE_HOSTS?: string;
}
interface ImportMeta {
  readonly env: ImportMetaEnv;
}
