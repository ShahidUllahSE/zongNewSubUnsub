const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

function buildMysqlUrl(db) {
  const port = db.port ?? 3306;
  const user = encodeURIComponent(db.user);
  const password = encodeURIComponent(db.password);
  return `mysql://${user}:${password}@${db.host}:${port}/${db.database}`;
}

const configPath = path.join(process.cwd(), 'config.json');
if (!fs.existsSync(configPath)) {
  console.error('Missing config.json. Copy config.example.json to config.json first.');
  process.exit(1);
}

const fileConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));
process.env.DATABASE_URL = buildMysqlUrl(fileConfig.db);

const prismaArgs = process.argv.slice(2);
if (prismaArgs.length === 0) {
  console.error('Usage: node scripts/with-config-prisma.cjs <prisma-args...>');
  process.exit(1);
}

execFileSync('npx', ['prisma', ...prismaArgs], {
  stdio: 'inherit',
  env: process.env,
});