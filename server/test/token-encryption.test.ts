import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Store } from '../src/store/store.js';

const tmpDirs: string[] = [];

function makeTempDb(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'chatscene-token-enc-'));
  tmpDirs.push(dir);
  return path.join(dir, 'chatscene.db');
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('шифрование токенов на диске в Store', () => {
  it('сохраняет chatTokens только в зашифрованном виде (AES-256-GCM) и расшифровывает при перезапуске с тем же ключом', () => {
    const dbPath = makeTempDb();
    const secret = 'test-session-secret-1234567890';
    const token = {
      accessToken: 'secret-access-token-xyz',
      refreshToken: 'secret-refresh-token-abc',
      expiresAt: 1_900_000_000_000,
    };

    const s1 = new Store(dbPath, { tokenSecret: secret });
    s1.upsertUser('42', 'viewer', 'Viewer', 1000);
    s1.setSkin('42', 'winter2');
    s1.setChatToken('42', token);

    const diskFile = `${dbPath}.json`;
    const rawText = readFileSync(diskFile, 'utf8');
    expect(rawText).not.toContain(token.accessToken);
    expect(rawText).not.toContain(token.refreshToken);

    const parsed = JSON.parse(rawText) as { chatTokens: Record<string, Record<string, unknown>> };
    expect(parsed.chatTokens['42']).toMatchObject({ v: 1, alg: 'aes-256-gcm' });
    expect(typeof parsed.chatTokens['42']?.iv).toBe('string');
    expect(typeof parsed.chatTokens['42']?.tag).toBe('string');
    expect(typeof parsed.chatTokens['42']?.data).toBe('string');

    // С тем же ключом токен восстанавливается корректно.
    const s2 = new Store(dbPath, { tokenSecret: secret });
    expect(s2.getChatToken('42')).toEqual(token);
    expect(s2.getSkin('42')).toBe('winter2');
  });

  it('отбрасывает токен при смене ключа, повреждении или попытке перенести шифртекст другому пользователю', () => {
    const dbPath = makeTempDb();
    const s1 = new Store(dbPath, { tokenSecret: 'key-one' });
    s1.setChatToken('10', { accessToken: 'at10', refreshToken: 'rt10', expiresAt: 2_000_000 });

    const diskFile = `${dbPath}.json`;
    const parsed = JSON.parse(readFileSync(diskFile, 'utf8')) as {
      chatTokens: Record<string, Record<string, unknown>>;
    };
    // Попытка подставить шифртекст пользователя 10 под userId 99 (проверка AAD)
    parsed.chatTokens['99'] = { ...parsed.chatTokens['10'] };
    writeFileSync(diskFile, JSON.stringify(parsed, null, 2), 'utf8');

    // С тем же ключом: user 10 валиден, user 99 отклонён (AAD mismatch) и вычищен с диска.
    const sameKey = new Store(dbPath, { tokenSecret: 'key-one' });
    expect(sameKey.getChatToken('10')).toEqual({ accessToken: 'at10', refreshToken: 'rt10', expiresAt: 2_000_000 });
    expect(sameKey.getChatToken('99')).toBeNull();
    const afterCleanup = JSON.parse(readFileSync(diskFile, 'utf8')) as {
      chatTokens: Record<string, unknown>;
    };
    expect(afterCleanup.chatTokens['99']).toBeUndefined();

    // С другим ключом токен 10 не расшифровывается и очищается с диска (пользователь просто перезайдёт).
    const wrongKey = new Store(dbPath, { tokenSecret: 'key-two' });
    expect(wrongKey.getChatToken('10')).toBeNull();
    const afterWrongKey = JSON.parse(readFileSync(diskFile, 'utf8')) as {
      chatTokens: Record<string, unknown>;
    };
    expect(afterWrongKey.chatTokens['10']).toBeUndefined();
  });

  it('удаляет старые незашифрованные токены с диска при миграции, сохраняя остальные данные пользователей', () => {
    const dbPath = makeTempDb();
    const diskFile = `${dbPath}.json`;
    writeFileSync(
      diskFile,
      JSON.stringify(
        {
          version: 1,
          users: [{ userId: '7', login: 'alice', displayName: 'Alice', skin: 'person2', lastLogin: 500 }],
          flags: [],
          settings: {},
          grants: {},
          chatTokens: {
            '7': { accessToken: 'legacy-plain-at', refreshToken: 'legacy-plain-rt', expiresAt: 999_999 },
          },
          userColors: {},
          userRoles: {},
          userBadges: {},
          hiddenSkins: [],
          feedbackCounter: 0,
          feedbackItems: [],
        },
        null,
        2,
      ),
      'utf8',
    );

    const migrated = new Store(dbPath, { tokenSecret: 'new-secret' });
    expect(migrated.getChatToken('7')).toBeNull();
    expect(migrated.getSkin('7')).toBe('person2');

    const rawAfter = readFileSync(diskFile, 'utf8');
    expect(rawAfter).not.toContain('legacy-plain-at');
    expect(rawAfter).not.toContain('legacy-plain-rt');
    const parsedAfter = JSON.parse(rawAfter) as { chatTokens: Record<string, unknown> };
    expect(parsedAfter.chatTokens).toEqual({});
  });
});
