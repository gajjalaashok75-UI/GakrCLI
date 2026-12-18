// test/unit/mcpIdeServer.test.ts
import { describe, it, expect, vi } from 'vitest';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';

// We test the pure helper functions and server behavior
// The actual VS Code API calls are mocked

describe('McpIdeServer', () => {
  describe('lockfile generation', () => {
    it('should generate a lockfile with required fields', async () => {
      const { generateLockfile } = await import('../../src/mcp/mcpIdeServer');

      const lockfile = generateLockfile(12345, 8080, '/workspace/project');

      expect(lockfile.pid).toBe(12345);
      expect(lockfile.port).toBe(8080);
      expect(lockfile.workspaceFolders).toEqual(['/workspace/project']);
      expect(lockfile.ideName).toBe('VS Code');
      expect(lockfile.transport).toBe('sse');
      expect(lockfile.authToken).toMatch(/^[a-f0-9]{64}$/); // 32 bytes hex
      expect(lockfile.createdAt).toBeDefined();
    });

    it('should generate unique tokens on each call', async () => {
      const { generateLockfile } = await import('../../src/mcp/mcpIdeServer');

      const a = generateLockfile(1, 80, '/a');
      const b = generateLockfile(1, 80, '/a');

      expect(a.authToken).not.toBe(b.authToken);
    });
  });

  describe('auth validation', () => {
    it('should reject requests without Authorization header', async () => {
      const { validateAuth } = await import('../../src/mcp/mcpIdeServer');

      expect(validateAuth(undefined, 'valid-token')).toBe(false);
      expect(validateAuth('', 'valid-token')).toBe(false);
    });

    it('should reject requests with wrong token', async () => {
      const { validateAuth } = await import('../../src/mcp/mcpIdeServer');

      expect(validateAuth('Bearer wrong-token', 'valid-token')).toBe(false);
    });

    it('should accept requests with correct Bearer token', async () => {
      const { validateAuth } = await import('../../src/mcp/mcpIdeServer');

      expect(validateAuth('Bearer valid-token', 'valid-token')).toBe(true);
    });
  });

  describe('CLI discovery and SSE transport', () => {
    it('writes the CLI lockfile and serves MCP over SSE', async () => {
      const { McpIdeServer } = await import('../../src/mcp/mcpIdeServer');
      const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'gakrcli-ide-'));
      const previousConfigDir = process.env.GAKR_CONFIG_DIR;
      process.env.GAKR_CONFIG_DIR = path.join(tempHome, '.gakrcli');
      const server = new McpIdeServer('/workspace/project');
      let sseReq: http.ClientRequest | undefined;
      try {
        const { port } = await server.start();
        const lockPath = path.join(tempHome, '.gakrcli', 'ide', `${port}.lock`);
        const lock = JSON.parse(fs.readFileSync(lockPath, 'utf-8'));
        expect(lock.workspaceFolders).toEqual(['/workspace/project']);
        expect(lock.transport).toBe('sse');
        expect(lock.ideName).toBe('VS Code');
        expect(lock.authToken).toMatch(/^[a-f0-9]{64}$/);

        let endpoint = '';
        let resolveEndpoint!: (value: string) => void;
        let resolveMessage!: (value: string) => void;
        const endpointPromise = new Promise<string>((resolve) => {
          resolveEndpoint = resolve;
        });
        const messagePromise = new Promise<string>((resolve) => {
          resolveMessage = resolve;
        });
        sseReq = http.get(`http://127.0.0.1:${port}/sse`, (res) => {
          let buffer = '';
          res.on('data', (chunk) => {
            buffer += chunk.toString();
            let split = buffer.indexOf('\n\n');
            while (split !== -1) {
              const block = buffer.slice(0, split);
              buffer = buffer.slice(split + 2);
              const event = block.match(/^event: (.+)$/m)?.[1];
              const data = block.match(/^data: (.+)$/m)?.[1];
              if (event === 'endpoint' && data) {
                endpoint = data;
                resolveEndpoint(data);
              } else if (event === 'message' && data) {
                resolveMessage(data);
              }
              split = buffer.indexOf('\n\n');
            }
          });
        });
        await endpointPromise;
        expect(endpoint).toContain('/messages?sessionId=');

        const post = await fetch(`http://127.0.0.1:${port}${endpoint}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
        });
        expect(post.status).toBe(202);
        const message = JSON.parse(await messagePromise);
        expect(message.result.tools.map((t: { name: string }) => t.name)).toEqual([
          'getDiagnostics',
          'executeCode',
        ]);
      } finally {
        sseReq?.destroy();
        server.dispose();
        if (previousConfigDir === undefined) delete process.env.GAKR_CONFIG_DIR;
        else process.env.GAKR_CONFIG_DIR = previousConfigDir;
        fs.rmSync(tempHome, { recursive: true, force: true });
      }
    });
  });

  describe('JSON-RPC routing', () => {
    it('should handle tools/list method', async () => {
      const { routeRequest } = await import('../../src/mcp/mcpIdeServer');

      const result = await routeRequest(
        { jsonrpc: '2.0', id: 1, method: 'tools/list' },
        { getDiagnostics: vi.fn(), executeCode: vi.fn() },
      );

      expect(result.result).toBeDefined();
      const tools = (result.result as { tools: Array<{ name: string }> }).tools;
      expect(tools).toHaveLength(2);
      expect(tools[0].name).toBe('getDiagnostics');
      expect(tools[1].name).toBe('executeCode');
    });

    it('should handle tools/call for getDiagnostics', async () => {
      const mockGetDiagnostics = vi.fn().mockResolvedValue([
        { file: 'test.ts', line: 10, message: 'Type error', severity: 'error' },
      ]);

      const { routeRequest } = await import('../../src/mcp/mcpIdeServer');

      const result = await routeRequest(
        {
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'getDiagnostics', arguments: {} },
        },
        { getDiagnostics: mockGetDiagnostics, executeCode: vi.fn() },
      );

      expect(mockGetDiagnostics).toHaveBeenCalled();
      expect(result.error).toBeUndefined();
    });

    it('should return error for unknown tool', async () => {
      const { routeRequest } = await import('../../src/mcp/mcpIdeServer');

      const result = await routeRequest(
        {
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: { name: 'nonexistent', arguments: {} },
        },
        { getDiagnostics: vi.fn(), executeCode: vi.fn() },
      );

      expect(result.error).toBeDefined();
      expect(result.error!.code).toBe(-32601);
    });

    it('should return error for unknown method', async () => {
      const { routeRequest } = await import('../../src/mcp/mcpIdeServer');

      const result = await routeRequest(
        { jsonrpc: '2.0', id: 4, method: 'unknown/method' },
        { getDiagnostics: vi.fn(), executeCode: vi.fn() },
      );

      expect(result.error).toBeDefined();
      expect(result.error!.code).toBe(-32601);
    });
  });
});
