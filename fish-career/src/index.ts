#!/usr/bin/env node
// fish.career entry point. No arguments starts the MCP server over stdio,
// which is what hosts run; every other word is a CLI command over the same
// application. See interfaces/cli/args.ts for the command list.

import { createApplicationFromHome } from './bootstrap/create-application.js';
import { createServerFromHome, packageVersion } from './bootstrap/create-server.js';
import { USAGE, wantsHelp } from './interfaces/cli/args.js';
import { runCli } from './interfaces/cli/cli.js';
import { startStdioServer } from './interfaces/mcp/server.js';

const argv = process.argv.slice(2);
const command = argv[0];

try {
  // Help and the version touch no state, so they come before the home exists.
  if (wantsHelp(argv)) {
    console.log(USAGE);
  } else if (command === '--version' || command === '-v') {
    console.log(packageVersion());
  } else if (command === undefined || command === 'mcp') {
    const server = createServerFromHome();
    // A person who typed `fish` sees a silent prompt otherwise. A host pipes
    // stdin, and stderr is not the protocol.
    if (process.stdin.isTTY) {
      console.error('fish MCP server on stdio, waiting for a host. For commands: fish --help');
    }
    await startStdioServer(server);
  } else {
    const app = createApplicationFromHome();
    process.exitCode = await runCli(argv, { app });
  }
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
}
