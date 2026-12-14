# Security Specification — NOLAN VOICE (Multi-User Isolation)

## 1. Data Invariants
1. **Strict Account Ownership**: Every `/users/{userId}` document, `/users/{userId}/glossary/{entryId}` rule, `/projects/{projectId}` document, and `/projects/{projectId}/cueChunks/{chunkId}` chunk MUST belong to a single verified Firebase user (`request.auth.uid` with `email_verified == true`).
2. **PII Isolation**: User profiles (`/users/{userId}`) contain personal details (`email`, `displayName`, `photoUrl`). Blanket `list` queries are forbidden (`allow list: if false;`), and single-document reads/writes require `request.auth.uid == userId`.
3. **Master Gate Sync**: Subcollections (`/users/{userId}/glossary/{entryId}` and `/projects/{projectId}/cueChunks/{chunkId}`) always verify ownership of the parent document via `exists()` + `get()` so deleted or reassigned parent access takes effect synchronously.
4. **Query Enforcer**: All `allow list` rules explicitly evaluate `resource.data.ownerId == request.auth.uid` so unauthorized scraping is rejected by Firestore rules.
5. **Immutable Identity & Server Timestamps**: `uid`, `ownerId`, `id`, `projectId`, and `createdAt` cannot be modified after creation, and `createdAt`/`updatedAt` must match `request.time`.

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Unauthenticated read/write** (`request.auth == null`) -> `PERMISSION_DENIED`
2. **Unverified email spoof** (`request.auth.token.email_verified == false`) -> `PERMISSION_DENIED`
3. **Cross-user profile read** (`User B` reads `/users/UserA`) -> `PERMISSION_DENIED`
4. **User collection enumeration** (`list /users`) -> `PERMISSION_DENIED`
5. **Identity spoofing on project creation** (`User A` sets `ownerId: "UserB"`) -> `PERMISSION_DENIED`
6. **Cross-user project list scraping** (`list /projects` without `where('ownerId', '==', uid)`) -> `PERMISSION_DENIED`
7. **Shadow field injection on update** (`{ title: "New", isAdmin: true, updatedAt: serverTimestamp() }`) -> `PERMISSION_DENIED`
8. **Owner reassignment attempt** (`update` changing `ownerId` from `UserA` to `UserB`) -> `PERMISSION_DENIED`
9. **Immutable `createdAt` tampering** (`update` modifying `createdAt`) -> `PERMISSION_DENIED`
10. **Client timestamp forgery** (`create` with client-chosen `createdAt != request.time`) -> `PERMISSION_DENIED`
11. **Oversized ID poisoning** (`projectId` > 128 chars or invalid characters like `../etc`) -> `PERMISSION_DENIED`
12. **Unbounded array / Denial-of-Wallet attack** (`cueChunks` with `cues.length > 150` or `title.length > 200`) -> `PERMISSION_DENIED`
13. **Non-admin listing userSessions or resolving alerts** (`User B` calls `list /userSessions` or `update /studioAlerts/{id}`) -> `PERMISSION_DENIED`
14. **Admin escalation spoof** (`User B` spoofing unverified email or non-admin email trying to read `/users/{UserA}`) -> `PERMISSION_DENIED`

