const express = require('express');
const router  = express.Router();
const { authenticate, authorize } = require('../middleware/auth');

const auth      = require('../controllers/authController');
const cases     = require('../controllers/caseController');
const analytics = require('../controllers/analyticsController');
const { upload, uploadEvidence, getEvidence, downloadEvidence } = require('../controllers/evidenceController');
const db        = require('../db/pool');

// ── Auth ──────────────────────────────────────────────────────────────────────
router.post('/auth/register', auth.register);
router.post('/auth/login',    auth.login);
router.get( '/auth/me',       authenticate, auth.me);

// ── Cases ─────────────────────────────────────────────────────────────────────
router.get( '/cases',           authenticate,                   cases.listCases);
router.get( '/cases/:caseID',   authenticate,                   cases.getCase);
router.post('/cases/file',      authenticate, authorize('survivor'), cases.fileCase);
router.post('/cases/assign',    authenticate, authorize('ngo','police'), cases.assignOfficer);
router.post('/cases/update',    authenticate, authorize('police'), cases.updateCase);
router.post('/cases/flag',      authenticate, authorize('police'), cases.flagCase);
router.post('/cases/consult',   authenticate, authorize('lawyer'), cases.addConsultation);
router.post('/cases/escalate',  authenticate, authorize('ngo'),  cases.escalateCase);

// ── Evidence ──────────────────────────────────────────────────────────────────
router.post('/evidence/upload',         authenticate, upload.single('file'), uploadEvidence);
router.get( '/evidence/:caseID',        authenticate, getEvidence);
router.get( '/evidence/download/:id',   authenticate, downloadEvidence);

// ── Analytics ─────────────────────────────────────────────────────────────────
router.get('/analytics/dashboard', authenticate, analytics.dashboardStats);
router.get('/analytics/officers',  authenticate, analytics.listOfficers);
router.get('/analytics/survivors', authenticate, authorize('ngo','lawyer'), analytics.listSurvivors);
router.get('/analytics/audit',     authenticate, authorize('ngo'), analytics.auditReport);

// ── Notifications ─────────────────────────────────────────────────────────────
router.get(  '/notifications',         authenticate, cases.getNotifications);
router.patch('/notifications/:id/read',authenticate, cases.markNotificationRead);

// ── Transaction Monitor demos (real DB, real execution) ───────────────────────
router.post('/txn/rollback-demo', authenticate, async (req, res) => {
  const { caseID } = req.body;
  const conn = await db.getConnection();
  try {
    const [before] = await conn.query('SELECT CaseID, Status, Progress_Pct FROM `Case` WHERE CaseID=?', [caseID]);
    if (!before.length) { conn.release(); return res.status(404).json({ success: false, msg: 'Case not found' }); }

    await conn.beginTransaction();
    await conn.query("UPDATE `Case` SET Status='Resolved', Progress_Pct=100 WHERE CaseID=?", [caseID]);
    const [during] = await conn.query('SELECT CaseID, Status, Progress_Pct FROM `Case` WHERE CaseID=?', [caseID]);
    await conn.rollback();
    const [after] = await conn.query('SELECT CaseID, Status, Progress_Pct FROM `Case` WHERE CaseID=?', [caseID]);
    conn.release();

    res.json({
      success: true,
      msg: 'Transaction rolled back — no changes persisted.',
      data: { before: before[0], during: during[0], after: after[0] }
    });
  } catch (err) {
    await conn.rollback(); conn.release();
    res.status(500).json({ success: false, msg: err.message });
  }
});

router.post('/txn/conflict-demo', authenticate, async (req, res) => {
  const { caseID, label } = req.body;
  const [rows] = await db.query('SELECT Progress_Pct FROM `Case` WHERE CaseID=?', [caseID]);
  if (!rows.length) return res.status(404).json({ success: false, msg: 'Case not found' });
  const before = rows[0].Progress_Pct;
  const newVal = Math.min(before + 10, 99);
  await new Promise(r => setTimeout(r, 1500));
  await db.query('UPDATE `Case` SET Progress_Pct=? WHERE CaseID=?', [newVal, caseID]);
  res.json({ success: true, label, msg: `No lock — ${before} → ${newVal}`, data: { before, written: newVal } });
});

router.post('/txn/conflict-locked', authenticate, async (req, res) => {
  const { caseID, label } = req.body;
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.query('SELECT Progress_Pct FROM `Case` WHERE CaseID=? FOR UPDATE', [caseID]);
    if (!rows.length) { await conn.rollback(); conn.release(); return res.status(404).json({ success: false, msg: 'Case not found' }); }
    const before = rows[0].Progress_Pct;
    const newVal = Math.min(before + 10, 99);
    await new Promise(r => setTimeout(r, 1500));
    await conn.query('UPDATE `Case` SET Progress_Pct=? WHERE CaseID=?', [newVal, caseID]);
    await conn.commit();
    conn.release();
    res.json({ success: true, label, msg: `FOR UPDATE lock — ${before} → ${newVal}`, data: { before, written: newVal } });
  } catch (err) {
    await conn.rollback(); conn.release();
    res.status(500).json({ success: false, msg: err.message });
  }
});

module.exports = router;
