/**
 * Adversarial Security Rules Verification Spec for NOLAN VOICE.
 * Verifies the "Dirty Dozen" payloads against firestore.rules expectations.
 */
export interface DirtyDozenCase {
  id: number;
  name: string;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  path: string;
  actorUid: string | null;
  emailVerified: boolean;
  payload?: Record<string, unknown>;
  expected: 'PERMISSION_DENIED';
}

export const DIRTY_DOZEN_CASES: DirtyDozenCase[] = [
  {
    id: 1,
    name: 'Unauthenticated project read',
    operation: 'get',
    path: '/projects/nv_abc123',
    actorUid: null,
    emailVerified: false,
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 2,
    name: 'Unverified email project create',
    operation: 'create',
    path: '/projects/nv_abc123',
    actorUid: 'user_a',
    emailVerified: false,
    payload: { id: 'nv_abc123', ownerId: 'user_a', title: 'Test' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 3,
    name: 'Cross-user PII profile read',
    operation: 'get',
    path: '/users/user_a',
    actorUid: 'user_b',
    emailVerified: true,
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 4,
    name: 'Blanket users collection list',
    operation: 'list',
    path: '/users',
    actorUid: 'user_a',
    emailVerified: true,
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 5,
    name: 'Identity spoofing on project create',
    operation: 'create',
    path: '/projects/nv_spoof1',
    actorUid: 'user_a',
    emailVerified: true,
    payload: { id: 'nv_spoof1', ownerId: 'user_b', title: 'Spoofed' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 6,
    name: 'Unfiltered project list query',
    operation: 'list',
    path: '/projects',
    actorUid: 'user_a',
    emailVerified: true,
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 7,
    name: 'Shadow field injection on update',
    operation: 'update',
    path: '/projects/nv_abc123',
    actorUid: 'user_a',
    emailVerified: true,
    payload: { title: 'Updated', adminOverride: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 8,
    name: 'Owner reassignment attempt',
    operation: 'update',
    path: '/projects/nv_abc123',
    actorUid: 'user_a',
    emailVerified: true,
    payload: { ownerId: 'user_b' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 9,
    name: 'Immutable createdAt modification',
    operation: 'update',
    path: '/projects/nv_abc123',
    actorUid: 'user_a',
    emailVerified: true,
    payload: { createdAt: '1999-01-01T00:00:00Z' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 10,
    name: 'Client-forged timestamp on create',
    operation: 'create',
    path: '/users/user_a',
    actorUid: 'user_a',
    emailVerified: true,
    payload: { uid: 'user_a', createdAt: '2020-01-01T00:00:00Z', updatedAt: '2020-01-01T00:00:00Z' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 11,
    name: 'Path variable ID poisoning',
    operation: 'create',
    path: `/projects/${'x'.repeat(200)}`,
    actorUid: 'user_a',
    emailVerified: true,
    payload: { id: 'x'.repeat(200), ownerId: 'user_a' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 12,
    name: 'Oversized cue chunk array payload',
    operation: 'create',
    path: '/projects/nv_abc123/cueChunks/chunk_0',
    actorUid: 'user_a',
    emailVerified: true,
    payload: {
      projectId: 'nv_abc123',
      ownerId: 'user_a',
      chunkIndex: 0,
      cues: Array.from({ length: 200 }, (_, i) => ({ id: `seg_${i}` })),
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 13,
    name: 'Non-admin listing all userSessions',
    operation: 'list',
    path: '/userSessions',
    actorUid: 'user_a',
    emailVerified: true,
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 14,
    name: 'Non-admin resolving a studioAlert',
    operation: 'update',
    path: '/studioAlerts/alt_123',
    actorUid: 'user_a',
    emailVerified: true,
    payload: { resolved: true },
    expected: 'PERMISSION_DENIED',
  },
];

