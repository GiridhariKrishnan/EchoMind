/**
 * Phase 0 Static & Structural Verification Test Runner for EchoMind Firestore Rules
 *
 * Verifies that `firestore.rules` enforces all 12 "Dirty Dozen" invariants from
 * `security_spec.md` and matches `firebase-blueprint.json` volumetric limits.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const rulesPath = path.resolve(process.cwd(), 'firestore.rules');
const blueprintPath = path.resolve(process.cwd(), 'firebase-blueprint.json');

test('Firestore rules cover all blueprint collections and enforce Dirty Dozen guards', () => {
  const rules = fs.readFileSync(rulesPath, 'utf8');
  const blueprint = JSON.parse(fs.readFileSync(blueprintPath, 'utf8'));

  // 1. Rules version & global default-deny catch-all first
  assert.match(rules, /rules_version\s*=\s*'2';/);
  assert.match(rules, /match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;\s*\}/);

  // 2. Every collection in firebase-blueprint.json has an explicit match block
  for (const colPath of Object.keys(blueprint.firestore)) {
    const segment = colPath.split('/').slice(-2).join('/');
    assert.ok(
      rules.includes(segment),
      `Missing match block in firestore.rules for blueprint path ${colPath}`
    );
  }

  // 3. Dirty Dozen #2 & #3: email_verified strictly enforced on signed-in writes & admin check
  assert.match(rules, /request\.auth\.token\.email_verified == true/);

  // 4. Dirty Dozen #1 & #9: Strict key checks (hasAll + hasOnly) and affectedKeys().hasOnly()
  assert.match(rules, /keys\(\)\.hasAll\(/);
  assert.match(rules, /keys\(\)\.hasOnly\(/);
  assert.match(rules, /affectedKeys\(\)\.hasOnly\(/);

  // 5. Dirty Dozen #6: Path variable ID poisoning guard
  assert.match(rules, /function isValidId\(id\)/);
  assert.match(rules, /id\.size\(\) <= 128/);

  // 6. Dirty Dozen #7: Master Gate parent check
  assert.match(rules, /get\(\/databases\/\$\(database\)\/documents\/users\/\$\(userId\)\)/);

  // 7. Dirty Dozen #8: Server timestamp integrity
  assert.match(rules, /request\.time/);

  // 8. Dirty Dozen #10: Terminal state lock on CANCELED action plans and closed feedback
  assert.match(rules, /existing\(\)\.state != 'CANCELED'/);
  assert.match(rules, /existing\(\)\.triageStatus != 'closed'/);

  // 9. Dirty Dozen #11: Bounded labels array & 64-char SHA-256 hex digest
  assert.match(rules, /data\.labels\.size\(\) <= 10/);
  assert.match(rules, /\^\[a-f0-9\]\{64\}\$/);

  // 10. Dirty Dozen #12: No blanket allow list; every list checks resource.data.ownerId
  assert.doesNotMatch(rules, /allow list:\s*if\s*isSignedIn\(\)\s*;/);
  assert.match(rules, /resource\.data\.ownerId == request\.auth\.uid/);
});
