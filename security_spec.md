# EchoMind Firestore Security Specification (Phase 0 TDD)

## 1. Data Invariants
1. **Master Gate**: No subcollection document under `/users/{userId}/...` may be read or written unless the parent `/users/{userId}` document exists and belongs to the authenticated, email-verified user (`uid == request.auth.uid`) or a verified admin.
2. **PII Isolation**: User email is stored exclusively in `/users/{userId}/private/profile`, never in `/users/{userId}` or shared subcollections, and is strictly readable/writable only by `isOwner(userId)` or `isAdmin()`.
3. **Identity Integrity**: Every document write must bind `ownerId` (or `uid` on `/users/{userId}`) strictly to `request.auth.uid`; immutable fields (`uid`, `ownerId`, `createdAt`, `planId`, `cardId`, `gapId`, `feedbackId`) cannot change on update.
4. **Temporal Integrity**: `createdAt` on create and `updatedAt` on create/update must strictly equal `request.time`.
5. **Terminal State Locking**: Once an `ActionPlanRecord` reaches `CANCELED` or a `FeedbackEventDoc` reaches `closed`, non-admin updates are rejected.
6. **Strict Keys & Volumetric Caps**: Every create validates exact required (`hasAll`) and allowed (`hasOnly`) keys; every update validates `affectedKeys().hasOnly(...)` inside named action branches; every string and array enforces explicit `.size()` limits and regex ID guards (`^[a-zA-Z0-9_\-]+$`).
7. **Query Enforcement**: Every `allow list` validates `resource.data.ownerId == request.auth.uid` so queries never depend on client filtering.

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Shadow Field Injection (UserWorkspace)**: Create `/users/{uid}` with extra field `isAdmin: true`. -> `PERMISSION_DENIED`.
2. **Unverified Email Write**: Attempt write when `request.auth.token.email_verified == false`. -> `PERMISSION_DENIED`.
3. **Admin Email Spoof**: Attempt admin read with `email: "giridharikrishnan@gmail.com"` and `email_verified: false`. -> `PERMISSION_DENIED`.
4. **Cross-User PII Read**: User B attempts `get` on `/users/{userA}/private/profile`. -> `PERMISSION_DENIED`.
5. **Owner Spoofing**: User A creates `/users/{userA}/savedCards/c1` with `ownerId: "userB"`. -> `PERMISSION_DENIED`.
6. **ID Poisoning**: Attempt `create` with a 200-character document ID containing `$` and spaces. -> `PERMISSION_DENIED`.
7. **Orphaned Subcollection Write**: Create `/users/{uid}/savedCards/c1` before parent `/users/{uid}` exists. -> `PERMISSION_DENIED`.
8. **Timestamp Forgery**: Create document with client-supplied `createdAt` != `request.time`. -> `PERMISSION_DENIED`.
9. **Immutable Field Mutation**: Update `ActionPlanRecord` attempting to change `ownerId` or `createdAt`. -> `PERMISSION_DENIED`.
10. **Terminal State Violation**: Update a `CANCELED` `ActionPlanRecord` back to `SUCCEEDED` as non-admin. -> `PERMISSION_DENIED`.
11. **Array & Payload Bomb**: Create `ActionPlanRecord` with 15 `labels` (`> 10`) or non-hex `payloadDigest`. -> `PERMISSION_DENIED`.
12. **Blanket List Scrape**: User B attempts `list` on `/users/{userA}/actionPlans`. -> `PERMISSION_DENIED`.
