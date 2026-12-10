import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { readCsMetadata } from '../../lib/cs-metadata';
import type { JsonObject } from '../../lib/doc';
import { EditorStore } from './editor-store';
import { type EditorHost, host } from './host';

// Opening metadata in the format before IdeaBlade Validation 0.4.0: converted in memory, not saved, and reported. The
// store talks to the file system through `host`; outside Electron that's a stand-in, whose file functions are
// replaced here with an in-memory file system.

const oldJson = {
  global: { validators: ['breeze'] },
  Person: { properties: { email: { required: true, validators: [{ name: 'email' }] } } },
};
const newJson = {
  global: { rules: ['breeze'] },
  Person: { properties: { email: { required: true, rules: [{ validator: 'email' }] } } },
};
const oldTs = { Address: { validators: [{ group: 'submit', validators: [{ name: 'zipCode', context: { name: 'kept' } }] }] } };
const newTs = { Address: { rules: [{ group: 'submit', rules: [{ validator: 'zipCode', context: { name: 'kept' } }] }] } };
const csFile = (json: object) =>
  `using IdeaBlade.Validation.Metadata;\n\n// Above the map: stays.\npublic static class Rules\n{\n    public const string Json = """\n${JSON.stringify(json, null, 2)}\n""";\n}\n`;

describe('opening metadata in the format before 0.4.0', () => {
  let files: Map<string, string>;
  let tsMaps: Map<string, JsonObject>;
  const original: Partial<EditorHost> = {};
  let store: EditorStore;

  beforeEach(() => {
    localStorage.clear();
    files = new Map([
      ['C:/app/old.json', JSON.stringify(oldJson, null, 2) + '\n'],
      ['C:/app/new.json', JSON.stringify(newJson, null, 2) + '\n'],
      ['C:/app/client.ts', '// a TS file: its map is read by the main process (stubbed below)\n'],
      ['C:/app/Rules.cs', csFile(oldJson)],
    ]);
    tsMaps = new Map([['C:/app/client.ts', oldTs]]);
    const stubs: Partial<EditorHost> = {
      readFile: async (path) => {
        if (!files.has(path)) throw new Error(`No such file: ${path}`);
        return { path, text: files.get(path)! };
      },
      saveFile: async (path, text) => {
        files.set(path, text);
        return path;
      },
      readTsMetadata: async (_text, fileName) => [{ name: 'clientMetadata', json: tsMaps.get(fileName)!, hasComments: false }],
      writeTsMetadata: async (_text, fileName, _name, json) => {
        tsMaps.set(fileName, json);
        return `// written\nexport const clientMetadata: ModelValidationMetadataMap = ${JSON.stringify(json)};\n`;
      },
      openFile: async () => ['C:/app/old.json', 'C:/app/client.ts', 'C:/app/Rules.cs'].map((path) => ({ path, text: files.get(path)! })),
      findProject: async () => undefined,
    };
    for (const key of Object.keys(stubs) as (keyof EditorHost)[]) {
      (original as Record<string, unknown>)[key] = host[key];
      (host as unknown as Record<string, unknown>)[key] = stubs[key];
    }
    store = TestBed.inject(EditorStore);
  });

  afterEach(() => {
    Object.assign(host, original);
    TestBed.resetTestingModule();
  });

  it('converts a JSON file, which opens with unsaved changes, and says so', async () => {
    await store.openPath('C:/app/old.json');
    const [doc] = store.documents();
    expect(doc.doc()).toEqual(newJson);
    expect(doc.dirty()).toBe(true);
    expect(doc.migrated()).toBe(true);
    expect(doc.jsonText()).toContain('"rules"');
    expect(files.get('C:/app/old.json')).toContain('"validators"'); // not written
    expect(store.migratedFiles()).toEqual(['C:/app/old.json']);
    expect(store.migrationNotice()).toContain('old.json was in the metadata format before IdeaBlade Validation 0.4.0');
    expect(store.status()).toContain('converted from the format before 0.4.0, not saved yet');
  });

  it('converts a map in a TS file and a JSON string in a C# file', async () => {
    await store.openPath('C:/app/client.ts');
    await store.openPath('C:/app/Rules.cs');
    const [ts, cs] = store.documents();
    expect(ts.doc()).toEqual(newTs);
    expect(cs.doc()).toEqual(newJson);
    expect(ts.dirty() && cs.dirty()).toBe(true);
    expect(store.migratedFiles()).toEqual(['C:/app/client.ts', 'C:/app/Rules.cs']);
  });

  it('lists every file converted in one open in one notice', async () => {
    await store.open(); // three files chosen at once
    expect(store.documents().length).toBe(3);
    expect(store.migrationNotice()).toContain('3 files were in the metadata format before IdeaBlade Validation 0.4.0 and have been converted: old.json, client.ts and Rules.cs.');
  });

  it('opens a file in the current format as before: unchanged, and without a notice', async () => {
    await store.openPath('C:/app/new.json');
    const [doc] = store.documents();
    expect(doc.dirty()).toBe(false);
    expect(doc.migrated()).toBe(false);
    expect(store.migrationNotice()).toBeUndefined();
    expect(store.status()).toBe('Opened new.json');
  });

  it('writes the new format when saved, and the file leaves the notice', async () => {
    await store.openPath('C:/app/old.json');
    await store.openPath('C:/app/Rules.cs');
    const [json, cs] = store.documents();
    expect(await store.save(json)).toBe(true);
    expect(JSON.parse(files.get('C:/app/old.json')!)).toEqual(newJson);
    expect(json.dirty()).toBe(false);
    expect(store.migratedFiles()).toEqual(['C:/app/Rules.cs']);
    // C#: only the JSON string is rewritten.
    expect(await store.save(cs)).toBe(true);
    const text = files.get('C:/app/Rules.cs')!;
    expect(text).toContain('// Above the map: stays.');
    expect(readCsMetadata(text)[0].json).toEqual(newJson);
    expect(store.migrationNotice()).toBeUndefined();
  });

  it('converts a file again when it is reloaded from disk in the old format', async () => {
    await store.openPath('C:/app/new.json');
    store.dismissMigrationNotice();
    const changed = JSON.stringify({ Order: { validators: ['required'] } });
    files.set('C:/app/new.json', changed);
    await store.reloadFromDisk('C:/app/new.json', changed);
    const [doc] = store.documents();
    expect(doc.doc()).toEqual({ Order: { rules: ['required'] } });
    expect(doc.dirty()).toBe(true);
    expect(store.migratedFiles()).toEqual(['C:/app/new.json']);
  });

  it('hides the notice when it is dismissed; the files stay converted and unsaved', async () => {
    await store.openPath('C:/app/old.json');
    store.dismissMigrationNotice();
    expect(store.migrationNotice()).toBeUndefined();
    expect(store.documents()[0].dirty()).toBe(true);
  });
});
