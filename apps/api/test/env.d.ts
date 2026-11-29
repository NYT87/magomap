declare namespace Cloudflare {
  interface Env {
    DB: D1Database;
    TEST_MIGRATIONS: import("cloudflare:test").D1Migration[];
    DB_DRIVER: "d1" | "postgres";
    KAKAO_REST_API_KEY: string;
    KAKAO_CLIENT_SECRET: string;
    KAKAO_REDIRECT_URI: string;
    KAKAO_EXTENSION_REDIRECT_URIS: string;
    KAKAO_JAVASCRIPT_KEY: string;
    ALLOWED_KAKAO_USER_IDS: string;
    SIGNING_SECRET: string;
    ALLOW_DEV_LOGIN: string;
    ALLOW_DEV_UPLOAD: string;
    APP_VERSION?: string;
    APP_COMMIT?: string;
    APP_BUILT_AT?: string;
  }
}
