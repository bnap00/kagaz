/** Instance-wide switches read from environment variables (Docker/Node) or Worker vars (Cloudflare). */
export function instanceSwitches(env: { MCP_ENABLED?: string; BACKUP_PRIVATE_2FA?: string }) {
  return {
    mcpEnabled: (env.MCP_ENABLED ?? 'true').trim().toLowerCase() !== 'false',
    backupPrivateTwofa: (env.BACKUP_PRIVATE_2FA ?? '').trim().toLowerCase() === 'allow',
  };
}
