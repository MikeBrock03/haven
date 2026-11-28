import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

function launch(name, cwd, args) {
  const proc = spawn('npm', args, {
    cwd,
    stdio: 'inherit',
    env: process.env,
  });
  proc.on('exit', (code) => {
    if (code !== 0 && code !== null) {
      console.error(`[${name}] exited with code ${code}`);
    }
  });
  return proc;
}

const server = launch('haven-server', path.join(root, 'server'), ['run', 'dev']);
const client = launch('haven-client', path.join(root, 'client'), ['run', 'dev']);

function cleanup() {
  server.kill('SIGTERM');
  client.kill('SIGTERM');
  process.exit(0);
}

process.on('SIGINT', cleanup);
process.on('SIGTERM', cleanup);
