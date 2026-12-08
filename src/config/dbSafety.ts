import fs from 'fs';
import path from 'path';

/** Production `subscribers` is pre-existing — never DDL or bulk delete via tooling. */
export const LEGACY_SUBSCRIBERS_TABLE = 'subscribers';

export function isLegacySubscribersProtected(): boolean {
  const configPath = path.join(process.cwd(), 'config.json');
  if (!fs.existsSync(configPath)) {
    return true;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8')) as {
      db?: { protectLegacySubscribersTable?: boolean };
    };
    if (parsed.db?.protectLegacySubscribersTable === false) {
      return false;
    }
  } catch {
    return true;
  }
  return true;
}

export function assertSubscriberTestWritesAllowed(action: string): void {
  if (process.env.ALLOW_LEGACY_SUBSCRIBER_TEST_WRITES === '1') {
    return;
  }
  if (isLegacySubscribersProtected()) {
    throw new Error(
      `${action} blocked: legacy \`${LEGACY_SUBSCRIBERS_TABLE}\` is protected. ` +
        'Use a throwaway DB, set db.protectLegacySubscribersTable to false only for dev, ' +
        'or set ALLOW_LEGACY_SUBSCRIBER_TEST_WRITES=1 for isolated test MSISDNs.'
    );
  }
}