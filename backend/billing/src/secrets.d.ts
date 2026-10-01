// Secret bindings are provisioned interactively, never in wrangler vars.
interface Env {
  SESSION_SECRET: string;
  TOKEN_ENCRYPTION_KEY: string;
  GOOGLE_CLIENT_EMAIL: string;
  GOOGLE_PRIVATE_KEY_PEM: string;
  ENTITLEMENT_SIGNING_PRIVATE_KEY_PEM: string;
  ENTITLEMENT_SIGNING_KID: string;
}
