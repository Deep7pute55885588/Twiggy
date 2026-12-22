import { afterEach, describe, expect, it, vi } from 'vitest';
import { getMcpAllowedHosts } from './mcp.js';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('MCP host configuration', () => {
  it('allows the Railway public domain when no explicit hosts are configured', () => {
    vi.stubEnv('MCP_ALLOWED_HOSTS', '');
    vi.stubEnv('RAILWAY_PUBLIC_DOMAIN', 'twiggy-production.up.railway.app');

    expect(getMcpAllowedHosts()).toEqual(['twiggy-production.up.railway.app']);
  });

  it('prefers an explicit allowlist over the Railway public domain', () => {
    vi.stubEnv('MCP_ALLOWED_HOSTS', 'api.example.com, admin.example.com');
    vi.stubEnv('RAILWAY_PUBLIC_DOMAIN', 'twiggy-production.up.railway.app');

    expect(getMcpAllowedHosts()).toEqual(['api.example.com', 'admin.example.com']);
  });
});
