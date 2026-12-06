import 'dotenv/config';
import { runEnterprisePreflight } from '../lib/config/preflight';

const report = runEnterprisePreflight();

console.log('OakAttest Enterprise Deployment Preflight');
console.log('=========================================');
for (const check of report.checks) {
  const badge =
    check.severity === 'pass' ? '[PASS]' : check.severity === 'warn' ? '[WARN]' : '[FAIL]';
  console.log(`${badge} ${check.label}: ${check.detail}`);
}

if (!report.ok) {
  console.error('\nPreflight failed. Fix the [FAIL] items above before deploying.');
  process.exit(1);
}

console.log('\nPreflight passed.');
