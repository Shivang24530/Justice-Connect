const mysql = require('mysql2');

const pool = mysql.createPool({
  host: process.env.DB_HOST || 'localhost',
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASS || 'your_database_password',
  database: process.env.DB_NAME || 'JusticeConnect',
  waitForConnections: true,
  connectionLimit: 15,
  queueLimit: 0,
  connectTimeout: 20000,
  timezone: '+00:00'
});

pool.getConnection((err, conn) => {
  if (err) {
    console.error('[DB] Connection pool error:', err.message);
    return;
  }
  console.log('[DB] MySQL pool connected');
  conn.release();
});

module.exports = pool.promise();
