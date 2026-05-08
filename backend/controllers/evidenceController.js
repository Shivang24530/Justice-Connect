const db = require('../db/pool');
const multer = require('multer');
const path = require('path');
const fs = require('fs');

const uploadDir = path.join(__dirname, '../../uploads');
if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadDir),
  filename: (req, file, cb) => {
    const unique = Date.now() + '-' + Math.round(Math.random() * 1e9);
    cb(null, unique + path.extname(file.originalname));
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const ok = /jpeg|jpg|png|gif|pdf|doc|docx|mp4|mov/.test(
      path.extname(file.originalname).toLowerCase()
    );
    ok ? cb(null, true) : cb(new Error('Unsupported file type'));
  }
});

async function uploadEvidence(req, res) {
  const { caseID, description } = req.body;
  const { role, roleID } = req.user;
  if (!req.file) return res.status(400).json({ success: false, msg: 'No file uploaded' });

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    // Access check
    if (role === 'survivor') {
      const [r] = await conn.query('SELECT VictimID FROM `Case` WHERE CaseID=?', [caseID]);
      if (!r.length || r[0].VictimID !== roleID) {
        await conn.rollback(); return res.status(403).json({ success: false, msg: 'Not your case' });
      }
    } else if (role === 'police') {
      const [r] = await conn.query('SELECT AssignedOfficer FROM `Case` WHERE CaseID=?', [caseID]);
      if (!r.length || r[0].AssignedOfficer !== roleID) {
        await conn.rollback(); return res.status(403).json({ success: false, msg: 'Not your assigned case' });
      }
    }

    const [result] = await conn.query(
      'INSERT INTO Evidence_Upload (CaseID, FileName, FilePath, FileType, FileSize, Description, UploadedBy) VALUES (?,?,?,?,?,?,?)',
      [caseID, req.file.originalname, req.file.filename, req.file.mimetype, req.file.size, description || '', role]
    );

    await conn.query(
      'INSERT INTO Case_Log (CaseID, Action, ActorRole, Note, LogDate) VALUES (?,?,?,?,NOW())',
      [caseID, 'Evidence Uploaded', role, `${req.file.originalname} (${(req.file.size/1024).toFixed(1)} KB)`]
    );

    await conn.commit();
    res.json({ success: true, msg: 'Evidence uploaded', data: { uploadID: result.insertId, fileName: req.file.originalname } });
  } catch (err) {
    await conn.rollback();
    res.status(500).json({ success: false, msg: err.message });
  } finally {
    conn.release();
  }
}

async function getEvidence(req, res) {
  const { caseID } = req.params;
  const { role, roleID } = req.user;
  try {
    if (role === 'survivor') {
      const [r] = await db.query('SELECT VictimID FROM `Case` WHERE CaseID=?', [caseID]);
      if (!r.length || r[0].VictimID !== roleID) return res.status(403).json({ success: false, msg: 'Access denied' });
    } else if (role === 'police') {
      const [r] = await db.query('SELECT AssignedOfficer FROM `Case` WHERE CaseID=?', [caseID]);
      if (!r.length || r[0].AssignedOfficer !== roleID) return res.status(403).json({ success: false, msg: 'Access denied' });
    }
    const [rows] = await db.query('SELECT * FROM Evidence_Upload WHERE CaseID=? ORDER BY UploadDate DESC', [caseID]);
    res.json({ success: true, data: rows });
  } catch (err) {
    res.status(500).json({ success: false, msg: err.message });
  }
}

async function downloadEvidence(req, res) {
  const { id } = req.params;
  try {
    const [rows] = await db.query('SELECT * FROM Evidence_Upload WHERE UploadID=?', [id]);
    if (!rows.length) return res.status(404).json({ success: false, msg: 'Not found' });
    const filePath = path.join(uploadDir, rows[0].FilePath);
    if (!fs.existsSync(filePath)) return res.status(404).json({ success: false, msg: 'File not on disk' });
    res.download(filePath, rows[0].FileName);
  } catch (err) {
    res.status(500).json({ success: false, msg: err.message });
  }
}

module.exports = { upload, uploadEvidence, getEvidence, downloadEvidence };
