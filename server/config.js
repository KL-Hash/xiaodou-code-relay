const NODE_ENV = process.env.NODE_ENV || 'development';
const PORT = Number(process.env.PORT || 8090);
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const CORS_ORIGIN = process.env.CORS_ORIGIN || '*';
const DB_PATH = process.env.DB_PATH || '';
const DATABASE_URL = process.env.DATABASE_URL || '';

if (NODE_ENV === 'production' && !ADMIN_PASSWORD) {
  throw new Error('生产环境必须设置 ADMIN_PASSWORD');
}

module.exports = {
  NODE_ENV,
  PORT,
  ADMIN_PASSWORD,
  CORS_ORIGIN,
  DB_PATH,
  DATABASE_URL,
  usePostgres: Boolean(DATABASE_URL),
};
