# DataClean AI — Security Specification (Phase 0: Payload-First Security TDD)

## 1. Core Data Invariants
1. **Initial Credit Allocation**: Every newly registered `users/{userId}` document MUST initialize with `credits == 2`, `totalProjectsCreated == 0`, `role == "user"`, `plan == "free"`, `referredBy == ""`, and `referralCount == 0`.
2. **Backend Project Limit Enforcement**: Creating `projects/{projectId}` MUST verify `users/{uid}.credits >= 1` and atomically decrement `users/{uid}.credits` by `1` (`getAfter == get - 1`) and increment `totalProjectsCreated` by `1` in the same batch. Users with `0` credits are strictly blocked at the Firestore database layer.
3. **Self-Referral Prevention**: Creating `referrals/{refereeUid}` MUST reject any payload where `referrerUid == request.auth.uid`. Updating `users/{userId}` with a referral bonus MUST reject `request.auth.uid == userId`.
4. **Duplicate Referral Prevention**: `referrals` documents are keyed strictly by `refereeUid`. Creating a second referral for the same user fails because the document already exists and `users/{uid}.referredBy` is immutable once non-empty.
5. **Atomic Referral Verification**: A referral credit bonus (`+2` credits and `+1` referralCount on `users/{referrerUid}`) is ONLY allowed when `referrals/{callerUid}` does not exist prior to the batch, exists after the batch (`existsAfter`), references a valid `referralCodes/{code}` owned by `referrerUid`, and binds `users/{callerUid}.referredBy == referrerUid`.
6. **PII Isolation**: `users/{userId}` contains `email`. Non-owner, non-admin users CANNOT `get` or `list` other users' documents. Referral code validation uses the non-PII `referralCodes/{code}` index with `allow list: if false`.
7. **Privilege Escalation Prevention**: Users can NEVER modify their own `role`, `plan`, or grant themselves arbitrary `credits`. Admin privileges require either a verified email matching the bootstrapped admin or a document in `/admins/{uid}`.
8. **Terminal State Locking**: Archived projects (`status == "archived"`) cannot be modified by non-admin users.
9. **Temporal Integrity & Immutability**: `createdAt == request.time` on creation and immutable thereafter; `updatedAt == request.time` on all writes; `ownerId`, `uid`, `referralCode`, and `id` are immutable.

## 2. The "Dirty Dozen" Adversarial Payloads (Must All Return PERMISSION_DENIED)
1. **Free-Credit Minting on Signup**: `create /users/attacker` with `credits: 999` (violates `credits == 2`).
2. **Self-Assigned Admin Role on Signup**: `create /users/attacker` with `role: "admin"` (violates `role == "user"`).
3. **Zero-Credit Project Creation Bypass**: `create /projects/proj_1` when `users/attacker.credits == 0` (violates `credits >= 1`).
4. **Unbilled Project Creation (Skipping Atomic Deduction)**: `create /projects/proj_2` without decrementing `users/attacker.credits` by `1` in the same batch (violates `getAfter` atomicity).
5. **Self-Referral Attack**: `create /referrals/attacker` with `referrerUid: "attacker"` (violates `referrerUid != request.auth.uid`).
6. **Duplicate Referral Replay**: `create /referrals/userB` when `/referrals/userB` already exists or `users/userB.referredBy != ""` (violates idempotent key & `referredBy == ""`).
7. **Unsolicited Credit Inflation**: `update /users/victim` setting `credits: existing + 2` without a verified `referrals/{callerUid}` creation in the same batch (violates `existsAfter` atomicity).
8. **Fake Referral Code Spoofing**: `create /referrals/userC` with `referralCode: "FAKE99"` not matching `/referralCodes/FAKE99` (violates `exists` + `referrerUid` check).
9. **Shadow Field Injection (Ghost Field)**: `update /projects/proj_1` adding `{ isVerified: true }` (violates `affectedKeys().hasOnly(...)` & `keys().hasOnly(...)`).
10. **PII Scraping Attack**: `get /users/victim` or `list /users` as non-admin `attacker` (violates PII isolation).
11. **Unverified Admin Email Spoofing**: Request with `auth.token.email == "bipashhansda91@gmail.com"` and `email_verified == false` attempting admin write (violates `email_verified == true`).
12. **Resource Poisoning / Oversized ID & Payload**: `create /projects/<200-char-junk-id>` or `update /projects/proj_1` setting `name` to a 500-char string or modifying an `"archived"` project (violates `isValidId`, `maxLength`, and terminal state locking).
