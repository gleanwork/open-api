import { beforeEach, describe, test, expect } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execa } from 'execa';
import yaml from 'js-yaml';
import { transform } from '../src/source-spec-transformer.js';

const SPEC_PATH = path.join(
  process.cwd(),
  'overlayed_specs',
  'glean-merged-spec.yaml',
);

const loadSpec = () => yaml.load(fs.readFileSync(SPEC_PATH, 'utf8'));
const hasMergedPlatformSpec = (spec) => Boolean(spec.paths?.['/api/search']);

describe('Client message type overlay', () => {
  const overlayPath = path.join(
    process.cwd(),
    'overlays',
    'client-modifications-overlay.yaml',
  );

  async function applyClientOverlay(spec) {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'client-overlay-'));
    const schemaPath = path.join(tmpRoot, 'input.yaml');
    const outputPath = path.join(tmpRoot, 'output.yaml');

    try {
      fs.writeFileSync(schemaPath, yaml.dump(spec));
      await execa(
        'speakeasy',
        [
          'overlay',
          'apply',
          '--schema',
          schemaPath,
          '--overlay',
          overlayPath,
          '--out',
          outputPath,
        ],
        { cwd: tmpRoot, timeout: 10_000 },
      );
      return yaml.load(fs.readFileSync(outputPath, 'utf8'));
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  }

  test.each(['inline', 'shared'])(
    'preserves the %s message type contract and existing overrides',
    async (enumShape) => {
      const spec = yaml.load(
        transform(
          fs.readFileSync(
            path.join(process.cwd(), 'tests', 'fixtures', 'client_rest.yaml'),
            'utf8',
          ),
          'client_rest.yaml',
        ),
      );
      const schemas = spec.components.schemas;
      expect(schemas).not.toHaveProperty('ChatMessageType');

      if (enumShape === 'shared') {
        const { description, ...messageType } =
          schemas.ChatMessage.properties.messageType;
        schemas.ChatMessageType = {
          ...messageType,
          description: 'Semantic type of a chat message.',
          'x-include-enum-class-prefix': true,
        };
        schemas.ChatMessage.properties.messageType = {
          $ref: '#/components/schemas/ChatMessageType',
          description,
        };
        schemas.GetChatRequest.properties.excludeMessageTypes = {
          type: 'array',
          items: { $ref: '#/components/schemas/ChatMessageType' },
        };
      }

      const result = await applyClientOverlay(spec);
      const expectedSchemas = structuredClone(schemas);
      expectedSchemas.ErrorInfo['x-speakeasy-name-override'] = 'GleanDataError';
      if (enumShape === 'shared') {
        expectedSchemas.ChatMessageType['x-speakeasy-name-override'] =
          'MessageType';
      }

      // Only SDK names change: refs, enum values, defaults and requiredness stay intact.
      expect(result.components.schemas).toEqual(expectedSchemas);
      expect(result.paths['/rest/api/v1/getchat'].post).toMatchObject({
        'x-speakeasy-name-override': 'retrieve',
        'x-speakeasy-group': 'client.chat',
      });
    },
  );
});

describe('Post-transformation smoke tests', () => {
  let spec;

  beforeEach(() => {
    spec = loadSpec();
  });

  test('spec parses successfully', () => {
    expect(spec && typeof spec === 'object').toBe(true);
  });

  test('server URL uses {instance}', () => {
    expect(spec.servers?.length).toBeGreaterThan(0);

    const url = spec.servers[0].url;

    expect(url.includes('{instance}')).toBe(true);
    expect(url.includes('{domain}')).toBe(false);
  });

  test('security scheme is APIToken only', () => {
    const schemes = spec.components?.securitySchemes ?? {};

    expect('APIToken' in schemes).toBe(true);
    expect('BearerAuth' in schemes).toBe(false);
    expect('actAsBearerToken' in schemes).toBe(false);
    expect('cookieAuth' in schemes).toBe(false);
  });

  test('chat stream requires APIToken security', () => {
    expect(spec.paths?.['/rest/api/v1/chat#stream']?.post?.security).toEqual([
      { APIToken: [] },
    ]);
  });

  test('contains IndexingShortcut component', () => {
    const schemas = spec.components?.schemas ?? {};

    expect('IndexingShortcut' in schemas).toBe(true);
  });

  test('overlay applied title', () => {
    expect(spec.info?.title).toBe('Glean API');
  });

  test('merged spec keeps existing version and source traceability', () => {
    expect(spec.info?.version).toBe('0.9.0');
    expect(spec.info?.['x-source-commit-sha']).toBeDefined();
    expect(spec.info?.['x-open-api-commit-sha']).toBeDefined();
  });

  test('existing merged tag groups are preserved', () => {
    const tagGroupNames = (spec['x-tagGroups'] ?? []).map(({ name }) => name);

    expect(tagGroupNames).toContain('Search & Generative AI');
    expect(tagGroupNames).toContain('Connected Content');
    expect(tagGroupNames).not.toEqual(['AI', 'Data Retrieval']);
  });

  test('all paths use expected base prefixes', () => {
    const paths = Object.keys(spec.paths ?? {});

    expect(paths.length).toBeGreaterThan(0);

    const allowedPrefixes = [
      '/rest/api/v1',
      '/api/index/v1',
      '/api/',
      '/rest/api/index/',
    ];
    const hasUnexpected = paths.some(
      (p) => !allowedPrefixes.some((prefix) => p.startsWith(prefix)),
    );

    expect(hasUnexpected).toBe(false);
  });

  test('Custom Metadata operations land under indexing.customMetadata SDK group', () => {
    const customMetadataOps = [
      {
        path: '/rest/api/index/document/{docId}/custom-metadata/{groupName}',
        method: 'put',
        nameOverride: 'upsert',
      },
      {
        path: '/rest/api/index/document/{docId}/custom-metadata/{groupName}',
        method: 'delete',
        nameOverride: 'delete',
      },
      {
        path: '/rest/api/index/custom-metadata/schema/{groupName}',
        method: 'get',
        nameOverride: 'getSchema',
      },
      {
        path: '/rest/api/index/custom-metadata/schema/{groupName}',
        method: 'put',
        nameOverride: 'upsertSchema',
      },
      {
        path: '/rest/api/index/custom-metadata/schema/{groupName}',
        method: 'delete',
        nameOverride: 'deleteSchema',
      },
    ];

    for (const { path, method, nameOverride } of customMetadataOps) {
      const operation = spec.paths?.[path]?.[method];

      expect(
        operation,
        `expected operation ${method.toUpperCase()} ${path}`,
      ).toBeDefined();
      expect(operation['x-speakeasy-group']).toBe('indexing.customMetadata');
      expect(operation['x-speakeasy-name-override']).toBe(nameOverride);
    }
  });

  test('CustomMetadataSchema is narrowed via CustomMetadataPropertyDefinition', () => {
    const schemas = spec.components?.schemas ?? {};

    const propertyDef = schemas.CustomMetadataPropertyDefinition;
    expect(
      propertyDef,
      'CustomMetadataPropertyDefinition schema',
    ).toBeDefined();
    expect(Object.keys(propertyDef.properties ?? {}).sort()).toEqual([
      'name',
      'propertyType',
      'skipIndexing',
    ]);
    expect(propertyDef.required).toEqual(['name', 'propertyType']);

    const customMetadataSchema = schemas.CustomMetadataSchema;
    expect(customMetadataSchema, 'CustomMetadataSchema').toBeDefined();
    expect(customMetadataSchema.properties?.metadataKeys?.items?.$ref).toBe(
      '#/components/schemas/CustomMetadataPropertyDefinition',
    );
  });

  test('Platform operations land under expected SDK groups', () => {
    if (!hasMergedPlatformSpec(spec)) {
      return;
    }

    const platformOps = [
      {
        path: '/api/agents/search',
        method: 'post',
        group: 'agents',
        nameOverride: 'search',
      },
      {
        path: '/api/agents/{agent_id}',
        method: 'get',
        group: 'agents',
        nameOverride: 'get',
      },
      {
        path: '/api/agents/{agent_id}/schemas',
        method: 'get',
        group: 'agents',
        nameOverride: 'getSchemas',
      },
      {
        path: '/api/agents/{agent_id}/runs',
        method: 'post',
        group: 'agents',
        nameOverride: 'createRun',
      },
      {
        path: '/api/search',
        method: 'post',
        group: 'search',
        nameOverride: 'query',
      },
    ];

    if (spec.paths?.['/api/chat']?.post) {
      platformOps.push({
        path: '/api/chat',
        method: 'post',
        group: 'chat',
        nameOverride: 'create',
      });
    }

    for (const { path, method, group, nameOverride } of platformOps) {
      const operation = spec.paths?.[path]?.[method];

      expect(
        operation,
        `expected operation ${method.toUpperCase()} ${path}`,
      ).toBeDefined();
      expect(operation['x-speakeasy-group']).toBe(group);
      expect(operation['x-speakeasy-name-override']).toBe(nameOverride);
      expect(operation['x-glean-sdk']).toBeUndefined();
    }
  });

  test('Platform merged spec splits agent run into JSON and stream variants', () => {
    if (!hasMergedPlatformSpec(spec)) {
      return;
    }

    const createRun = spec.paths?.['/api/agents/{agent_id}/runs']?.post;
    const createRunStream =
      spec.paths?.['/api/agents/{agent_id}/runs#stream']?.post;

    expect(createRun?.responses?.['200']?.content).not.toHaveProperty(
      'text/event-stream',
    );
    expect(
      createRunStream?.responses?.['200']?.content?.['text/event-stream']
        ?.schema?.$ref,
    ).toBe('#/components/schemas/PlatformAgentRunStreamEvent');
  });

  test('Platform private runtime gates do not reach merged spec', () => {
    if (!hasMergedPlatformSpec(spec)) {
      return;
    }

    expect(JSON.stringify(spec)).not.toContain('gated-by');
  });

  test('every operation carries an x-speakeasy-group with an allowed top-level namespace', () => {
    // The SDK namespace is derived from x-speakeasy-group. Any operation
    // without a group silently falls back to its `tags` and leaks a method to
    // the SDK top level. The top level is reserved for the Platform API, so
    // client/indexing operations must be nested under `client.*` / `indexing.*`.
    // `admin` is allowed so that any `admin.*` Platform endpoint (including
    // Admin Usage) can ship.
    const platformSegments = new Set([
      'admin',
      'agents',
      'anonymousauthtokens',
      'chat',
      'departments',
      'documents',
      'models',
      'search',
      'skills',
      'triggers',
      'usage',
      'users',
    ]);
    const allowedTopLevelSegments = new Set([
      'client',
      'indexing',
      ...platformSegments,
    ]);

    const methods = ['get', 'post', 'put', 'delete', 'patch'];

    const ungrouped = [];
    const badTopLevel = [];

    for (const [path, pathItem] of Object.entries(spec.paths ?? {})) {
      for (const method of methods) {
        const operation = pathItem?.[method];
        if (!operation) continue;

        const group = operation['x-speakeasy-group'];
        if (!group) {
          ungrouped.push(`${method.toUpperCase()} ${path}`);
          continue;
        }

        const topLevelSegment = group.split('.')[0];
        if (!allowedTopLevelSegments.has(topLevelSegment)) {
          badTopLevel.push(`${method.toUpperCase()} ${path} -> ${group}`);
        }
      }
    }

    expect(
      ungrouped,
      `operations missing x-speakeasy-group (they would leak to the SDK top level via their tags):\n${ungrouped.join('\n')}`,
    ).toEqual([]);
    expect(
      badTopLevel,
      `operations with an unexpected top-level SDK namespace:\n${badTopLevel.join('\n')}`,
    ).toEqual([]);
  });

  test('Transform keeps beta Documents operations in the documents group', () => {
    // Operation ids, SDK methods, and stages match the Documents operations in
    // source_specs/platform.yaml.
    const source = {
      openapi: '3.1.0',
      servers: [{ url: 'https://{domain}-be.glean.com/api' }],
      paths: {
        '/documents': {
          get: {
            operationId: 'platform-documents-get-by-url',
            'x-visibility': 'Public',
            'x-glean-sdk': { group: 'documents', method: 'getByUrl' },
            'x-glean-release': { stage: 'beta' },
            responses: { 200: { description: 'Successful response.' } },
          },
        },
        '/documents/{document_id}': {
          get: {
            operationId: 'platform-documents-get',
            'x-visibility': 'Public',
            'x-glean-sdk': { group: 'documents', method: 'getById' },
            'x-glean-release': { stage: 'beta' },
            responses: { 200: { description: 'Successful response.' } },
          },
        },
        '/documents/batch': {
          post: {
            operationId: 'platform-documents-batch',
            'x-visibility': 'Public',
            'x-glean-sdk': { group: 'documents', method: 'batch' },
            'x-glean-release': { stage: 'beta' },
            responses: { 200: { description: 'Successful batch retrieval.' } },
          },
        },
      },
    };

    const transformed = yaml.load(
      transform(yaml.dump(source), 'platform.yaml'),
    );

    const documentsOps = [
      {
        path: '/api/documents',
        method: 'get',
        operationId: 'platform-documents-get-by-url',
        nameOverride: 'getByUrl',
      },
      {
        path: '/api/documents/{document_id}',
        method: 'get',
        operationId: 'platform-documents-get',
        nameOverride: 'getById',
      },
      {
        path: '/api/documents/batch',
        method: 'post',
        operationId: 'platform-documents-batch',
        nameOverride: 'batch',
      },
    ];

    expect(Object.keys(transformed.paths).sort()).toEqual(
      documentsOps.map(({ path }) => path).sort(),
    );

    for (const { path, method, operationId, nameOverride } of documentsOps) {
      const operation = transformed.paths[path][method];

      expect(operation, `${method.toUpperCase()} ${path}`).toBeDefined();
      expect(operation.operationId).toBe(operationId);
      expect(operation['x-visibility']).toBe('Public');
      expect(operation['x-speakeasy-group']).toBe('documents');
      expect(operation['x-speakeasy-name-override']).toBe(nameOverride);
      expect(operation['x-glean-release']).toEqual({ stage: 'beta' });
    }
  });
});
