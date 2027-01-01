import assert from 'node:assert/strict';
import { createTestHost } from '@gopeed/testing';

const url = process.argv[2];
if (!url) throw new Error('Pass a public URL to pnpm smoke');
const host = await createTestHost({
  extensionDir: process.cwd(),
  binaryPath: process.env.GOPEED_CLI,
});
try {
  const [extension] = await host.client.getExtensions();
  const { res } = await host.resolve({
    url,
    extension: { identity: extension.identity },
    browser: { anchor: { id: 'video' } },
  });
  assert.ok(res.files?.length, 'Expected at least one file');
  console.log(extension.identity, extension.version, res.files.length, res.files[0].name);
} finally {
  await host.dispose();
}
