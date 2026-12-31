# Tasks

## 1. Protect stored secrets

- [x] 1.1 Encrypt credential fields, migrate plain rows at startup, check the key, and return only public account fields. [REQ-CRED-001] [REQ-CRED-002] Verify: `npm run build -w apps/backend && npm run test:integration:isolated tests/integration/CredentialRoutes.test.ts`

## 2. Require a session

- [x] 2.1 Add the session store, the sign-in routes and the check in front of every API route. Limit failed attempts and refuse a weak password at startup. [REQ-ACC-001] Verify: `npm run build -w apps/backend && npm run test:integration:isolated tests/integration/OperatorSession.test.ts`

## 3. Renew tokens

- [x] 3.1 Renew tokens from a stored deadline in the worker with the documented endpoint. Cover failure, expiry and a replaced token. [REQ-TOK-001] Verify: `npm run build -w apps/backend && npm run test:studio:isolated tests/studio/tokens.studio.ts && npm run test:studio:isolated tests/studio/provider.studio.ts && npm run test:studio:isolated tests/studio/recovery.studio.ts`

## 4. Connect the screens and the deployment

- [ ] 4.1 Add the sign-in screen, the return to unsaved work, account expiry and the warning. [REQ-ACC-002] [REQ-TOK-002] Verify: `npm run build -w apps/frontend && npm run lint -w apps/frontend && npm run test:browser -w apps/frontend`
- [ ] 4.2 Require the password and the key in Compose and create them in the start scripts. Sign in from the release runner. [REQ-ACC-001] [REQ-CRED-001] Verify: `npm run build --workspaces && npm run test:studio:isolated && npm run test:integration:isolated`
