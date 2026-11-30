// One-time: registers EchoMail as a public OAuth client with Resend (PKCE only, no secret).
// Prints the client id to put in .env (MAIN_VITE_RESEND_OAUTH_CLIENT_ID) and on Convex (RESEND_OAUTH_CLIENT_ID).
// Resend allows any port on a registered loopback redirect, so one URI covers every launch.
const res = await fetch("https://api.resend.com/oauth/register", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    client_name: "EchoMail",
    redirect_uris: ["http://127.0.0.1/oauth/callback"],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    scope: "full_access",
    token_endpoint_auth_method: "none",
  }),
});
const body = await res.json();
if (!res.ok) {
  console.error(`Registration failed (${res.status}):`, body.error_description ?? body.error ?? body);
  process.exit(1);
}
console.log(`Registered. Client id: ${body.client_id}\n`);
console.log("Next:");
console.log(`  echo 'MAIN_VITE_RESEND_OAUTH_CLIENT_ID=${body.client_id}' >> .env`);
console.log(`  npx convex env set RESEND_OAUTH_CLIENT_ID ${body.client_id}`);
