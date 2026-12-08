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
  console.error('Missing config.json. Copy config.example.json to config.json and set db.host, db.user, db.password, db.database.');
  process.exit(1);
}

const fileConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));
if (!fileConfig.db?.host || !fileConfig.db?.user || fileConfig.db.password === undefined || !fileConfig.db?.database) {
  console.error('config.json: db.host, db.user, db.password, and db.database are required.');
  process.exit(1);
}

const dbPort = fileConfig.db.port ?? 3306;
const databaseUrl = buildMysqlUrl(fileConfig.db);

const envPath = path.join(process.cwd(), '.env');
if (fs.existsSync(envPath)) {
  const dotenvBody = fs.readFileSync(envPath, 'utf8');
  if (/^\s*DATABASE_URL\s*=/m.test(dotenvBody)) {
    console.warn(
      '[prisma] Warning: .env contains DATABASE_URL. prisma:push uses config.json only; remove DATABASE_URL from .env to avoid confusion.'
    );
  }
}

console.warn(
  '[prisma] WARNING: "prisma db push" on a shared DB can DROP tables not in schema.prisma. Prefer: npm run db:setup'
);
console.log(
  `[prisma] Using config.json → mysql://${fileConfig.db.user}@${fileConfig.db.host}:${dbPort}/${fileConfig.db.database}`
);

const env = { ...process.env };
delete env.DATABASE_URL;
env.DATABASE_URL = databaseUrl;

const prismaArgs = process.argv.slice(2);
if (prismaArgs.length === 0) {
  console.error('Usage: node scripts/with-config-prisma.cjs <prisma-args...>');
  process.exit(1);
}

const joined = prismaArgs.join(' ').toLowerCase();
if (
  joined.includes('db push') ||
  joined.includes('migrate') ||
  prismaArgs[0] === 'migrate' ||
  (prismaArgs[0] === 'db' && prismaArgs[1] === 'push')
) {
  console.error(
    '[prisma] BLOCKED: prisma db push / migrate would risk the legacy `subscribers` table.'
  );
  console.error('[prisma] Use npm run db:setup for reverse_flow_logs only. Never migrate subscribers.');
  process.exit(1);
}

execFileSync('npx', ['prisma', ...prismaArgs], {
  stdio: 'inherit',
  env,
});