const express = require('express');
const cors = require('cors');
const path = require('path');

const app = express();

app.use(cors());
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

// Serve uploaded files
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

// Serve frontend
app.use(express.static(path.join(__dirname, 'public')));

// API routes
app.use('/api', require('./backend/routes/index'));

// Global error handler
app.use((err, req, res, next) => {
  console.error('[Server] Unhandled error:', err);
  res.status(500).json({ success: false, msg: err.message || 'Internal server error' });
});

// SPA fallback
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

process.on('uncaughtException', (err) => console.error('[Process] Uncaught Exception:', err));
process.on('unhandledRejection', (err) => console.error('[Process] Unhandled Rejection:', err));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`[Server] JusticeConnect running on http://localhost:${PORT}`));
