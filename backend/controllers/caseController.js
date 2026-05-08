const db = require('../db/pool');

// ── List cases (role-filtered) ────────────────────────────────────────────────
async function listCases(req, res) {
  const { role, roleID } = req.user;
  try {
    let rows;
    const base = `
      SELECT c.*, IFNULL(o.Name,'Unassigned') AS OfficerName,
             s.TrustScore,
             (SELECT COUNT(*) FROM Evidence_Upload e WHERE e.CaseID = c.CaseID) AS EvidenceCount,
             (SELECT COUNT(*) FROM Case_Log cl WHERE cl.CaseID = c.CaseID) AS LogCount
      FROM \`Case\` c
      LEFT JOIN Officer o ON c.AssignedOfficer = o.BadgeNumber
      LEFT JOIN Survivor s ON c.VictimID = s.SurvivorID`;

    if (role === 'survivor')
      [rows] = await db.query(base + ' WHERE c.VictimID=? ORDER BY c.CaseID DESC', [roleID]);
    else if (role === 'police')
      [rows] = await db.query(base + ' WHERE c.AssignedOfficer=? ORDER BY c.CaseID DESC', [roleID]);
    else
      [rows] = await db.query(base + ' ORDER BY c.CaseID DESC');

    res.json({ success: true, data: rows });
  } catch (err) {
    res.status(500).json({ success: false, msg: err.message });
  }
}

// ── Get single case ───────────────────────────────────────────────────────────
async function getCase(req, res) {
  const { caseID } = req.params;
  const { role, roleID } = req.user;
  try {
    const [rows] = await db.query(`
      SELECT c.*, IFNULL(o.Name,'Unassigned') AS OfficerName,
             s.TrustScore, s.EncryptedIdentity
      FROM \`Case\` c
      LEFT JOIN Officer o ON c.AssignedOfficer = o.BadgeNumber
      LEFT JOIN Survivor s ON c.VictimID = s.SurvivorID
      WHERE c.CaseID=?`, [caseID]);

    if (!rows.length) return res.status(404).json({ success: false, msg: 'Case not found' });
    const c = rows[0];

    if (role === 'survivor' && c.VictimID !== roleID)
      return res.status(403).json({ success: false, msg: 'Access denied' });
    if (role === 'police' && c.AssignedOfficer !== roleID)
      return res.status(403).json({ success: false, msg: 'Not your assigned case' });

    const [logs]     = await db.query('SELECT * FROM Case_Log WHERE CaseID=? ORDER BY LogID DESC', [caseID]);
    const [evidence] = await db.query('SELECT * FROM Evidence_Upload WHERE CaseID=? ORDER BY UploadDate DESC', [caseID]);
    const [flags]    = await db.query(`
      SELECT f.*, o.Name AS OfficerName FROM Flags_Spam f
      JOIN Officer o ON f.OfficerID = o.BadgeNumber
      WHERE f.CaseID=? ORDER BY f.FlagDate DESC`, [caseID]);

    res.json({ success: true, data: { case: c, logs, evidence, flags } });
  } catch (err) {
    res.status(500).json({ success: false, msg: err.message });
  }
}

// ── File case (atomic: Case + Files + Case_Log) ───────────────────────────────
async function fileCase(req, res) {
  const { location, anonymous } = req.body;
  const { roleID } = req.user;
  if (!location) return res.status(400).json({ success: false, msg: 'Location required' });

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const [sur] = await conn.query('SELECT TrustScore FROM Survivor WHERE SurvivorID=?', [roleID]);
    if (!sur.length) { await conn.rollback(); return res.status(404).json({ success: false, msg: 'Survivor not found' }); }
    if (sur[0].TrustScore <= 0) { await conn.rollback(); return res.status(403).json({ success: false, msg: 'Filing blocked: trust score is 0' }); }

    const [mx] = await conn.query('SELECT MAX(CaseID) AS m FROM `Case`');
    const newID = (mx[0].m || 4000) + 1;

    await conn.query(
      "INSERT INTO `Case` (CaseID, Status, Progress_Pct, Location, VictimID, IsAnonymous) VALUES (?,?,0,?,?,?)",
      [newID, 'Pending Action', location, roleID, anonymous ? 1 : 0]
    );

    // This INSERT fires trg_prevent_low_trust_filing
    await conn.query(
      'INSERT INTO Files (CaseID, SurvivorID, FileDate) VALUES (?,?,CURDATE())',
      [newID, roleID]
    );

    await conn.query(
      'INSERT INTO Case_Log (CaseID, Action, ActorRole, Note, LogDate) VALUES (?,?,?,?,NOW())',
      [newID, 'Case Filed', 'survivor', `Filed from ${location}${anonymous ? ' (anonymous)' : ''}`]
    );

    await conn.commit();

    // Non-critical notification
    db.query(
      'INSERT INTO Notification (UserID, Message) VALUES ((SELECT UserID FROM Survivor WHERE SurvivorID=?),?)',
      [roleID, `Your case #${newID} has been filed and is pending review.`]
    ).catch(() => {});

    res.json({ success: true, msg: 'Case filed', data: { caseID: newID, location, status: 'Pending Action' } });
  } catch (err) {
    await conn.rollback();
    if (err.sqlState === '45000') return res.status(403).json({ success: false, msg: err.message });
    res.status(500).json({ success: false, msg: err.message });
  } finally {
    conn.release();
  }
}

// ── Assign officer (atomic: UPDATE Case + Case_Log) ───────────────────────────
async function assignOfficer(req, res) {
  const { caseID, badgeNumber } = req.body;
  if (!caseID || !badgeNumber)
    return res.status(400).json({ success: false, msg: 'caseID and badgeNumber required' });

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const [caseRow] = await conn.query('SELECT * FROM `Case` WHERE CaseID=?', [caseID]);
    if (!caseRow.length) { await conn.rollback(); return res.status(404).json({ success: false, msg: 'Case not found' }); }
    if (caseRow[0].Status === 'Resolved') { await conn.rollback(); return res.status(400).json({ success: false, msg: 'Cannot reassign a resolved case' }); }

    const [offRow] = await conn.query('SELECT Name FROM Officer WHERE BadgeNumber=?', [badgeNumber]);
    if (!offRow.length) { await conn.rollback(); return res.status(404).json({ success: false, msg: 'Officer not found' }); }

    await conn.query(
      "UPDATE `Case` SET AssignedOfficer=?, Status='Under Investigation', Progress_Pct=GREATEST(Progress_Pct,20) WHERE CaseID=?",
      [badgeNumber, caseID]
    );

    await conn.query(
      'INSERT INTO Case_Log (CaseID, Action, ActorRole, Note, LogDate) VALUES (?,?,?,?,NOW())',
      [caseID, 'Officer Assigned', req.user.role, `${offRow[0].Name} (Badge #${badgeNumber}) assigned`]
    );

    await conn.commit();

    db.query(
      'INSERT INTO Notification (UserID, Message) VALUES ((SELECT UserID FROM Officer WHERE BadgeNumber=?),?)',
      [badgeNumber, `Case #${caseID} has been assigned to you.`]
    ).catch(() => {});

    res.json({ success: true, msg: `Officer ${offRow[0].Name} assigned to case #${caseID}`, data: { caseID, badgeNumber } });
  } catch (err) {
    await conn.rollback();
    res.status(500).json({ success: false, msg: err.message });
  } finally {
    conn.release();
  }
}

// ── Update case status (enforced transitions) ─────────────────────────────────
async function updateCase(req, res) {
  const { caseID, status, progress, note } = req.body;
  const { roleID } = req.user;

  const VALID = {
    'Pending Action': ['Under Investigation'],
    'Under Investigation': ['Resolved', 'Under Investigation'],
    'Resolved': []
  };

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const [rows] = await conn.query(
      'SELECT * FROM `Case` WHERE CaseID=? AND AssignedOfficer=?', [caseID, roleID]
    );
    if (!rows.length) { await conn.rollback(); return res.status(403).json({ success: false, msg: 'Not your assigned case' }); }

    const cur = rows[0];
    if (!(VALID[cur.Status] || []).includes(status)) {
      await conn.rollback();
      return res.status(400).json({ success: false, msg: `Invalid transition: ${cur.Status} → ${status}` });
    }

    // trg_auto_close_resolved_case fires here (sets Progress_Pct=100 on Resolved)
    await conn.query(
      'UPDATE `Case` SET Status=?, Progress_Pct=? WHERE CaseID=?',
      [status, progress ?? cur.Progress_Pct, caseID]
    );

    await conn.query(
      'INSERT INTO Case_Log (CaseID, Action, ActorRole, Note, LogDate) VALUES (?,?,?,?,NOW())',
      [caseID, `Status → ${status}`, 'police', note || `Status updated to ${status}`]
    );

    await conn.commit();

    db.query(
      'INSERT INTO Notification (UserID, Message) VALUES ((SELECT UserID FROM Survivor WHERE SurvivorID=?),?)',
      [cur.VictimID, `Case #${caseID} status updated to: ${status}`]
    ).catch(() => {});

    const [updated] = await db.query('SELECT * FROM `Case` WHERE CaseID=?', [caseID]);
    res.json({ success: true, msg: `Updated to ${status}`, data: updated[0] });
  } catch (err) {
    await conn.rollback();
    res.status(500).json({ success: false, msg: err.message });
  } finally {
    conn.release();
  }
}

// ── Flag spam (transaction wrapping trigger) ──────────────────────────────────
async function flagCase(req, res) {
  const { caseID, reason } = req.body;
  const { roleID } = req.user;

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const [caseRow] = await conn.query(
      'SELECT VictimID FROM `Case` WHERE CaseID=? AND AssignedOfficer=?', [caseID, roleID]
    );
    if (!caseRow.length) { await conn.rollback(); return res.status(403).json({ success: false, msg: 'Not your assigned case' }); }

    const victim = caseRow[0].VictimID;
    const [before] = await conn.query('SELECT TrustScore FROM Survivor WHERE SurvivorID=?', [victim]);
    const trustBefore = before[0].TrustScore;

    // trg_flag_spam_reduce_trust fires on this INSERT
    await conn.query(
      'INSERT INTO Flags_Spam (OfficerID, CaseID, FlagDate, Reason) VALUES (?,?,CURDATE(),?)',
      [roleID, caseID, reason || 'Marked as spam']
    );

    await conn.query(
      'INSERT INTO Case_Log (CaseID, Action, ActorRole, Note, LogDate) VALUES (?,?,?,?,NOW())',
      [caseID, 'Flagged as Spam', 'police', reason || 'Marked as suspicious']
    );

    const [after] = await conn.query('SELECT TrustScore FROM Survivor WHERE SurvivorID=?', [victim]);
    const trustAfter = after[0].TrustScore;

    await conn.commit();
    res.json({
      success: true,
      msg: 'Flagged. Trust score trigger fired.',
      data: { survivorID: victim, trustBefore, trustAfter, deducted: trustBefore - trustAfter }
    });
  } catch (err) {
    await conn.rollback();
    res.status(500).json({ success: false, msg: err.message });
  } finally {
    conn.release();
  }
}

// ── Lawyer consultation ───────────────────────────────────────────────────────
async function addConsultation(req, res) {
  const { caseID, remarks } = req.body;
  const { roleID } = req.user;
  try {
    await db.query(
      'INSERT INTO Consultation (CaseID, LawyerID, Remarks) VALUES (?,?,?)',
      [caseID, roleID, remarks]
    );
    await db.query(
      'INSERT INTO Case_Log (CaseID, Action, ActorRole, Note, LogDate) VALUES (?,?,?,?,NOW())',
      [caseID, 'Legal Consultation Added', 'lawyer', remarks]
    );
    res.json({ success: true, msg: 'Consultation recorded' });
  } catch (err) {
    res.status(500).json({ success: false, msg: err.message });
  }
}

// ── NGO escalate ──────────────────────────────────────────────────────────────
async function escalateCase(req, res) {
  const { caseID, note } = req.body;
  try {
    await db.query(
      'INSERT INTO Case_Log (CaseID, Action, ActorRole, Note, LogDate) VALUES (?,?,?,?,NOW())',
      [caseID, 'Escalated by NGO', 'ngo', note || 'Case escalated due to delay']
    );
    res.json({ success: true, msg: 'Case escalated' });
  } catch (err) {
    res.status(500).json({ success: false, msg: err.message });
  }
}

// ── Notifications ─────────────────────────────────────────────────────────────
async function getNotifications(req, res) {
  try {
    const [rows] = await db.query(
      'SELECT * FROM Notification WHERE UserID=? ORDER BY CreatedAt DESC LIMIT 20',
      [req.user.userID]
    );
    res.json({ success: true, data: rows });
  } catch (err) {
    res.status(500).json({ success: false, msg: err.message });
  }
}

async function markNotificationRead(req, res) {
  try {
    await db.query('UPDATE Notification SET IsRead=1 WHERE NotifID=? AND UserID=?', [req.params.id, req.user.userID]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, msg: err.message });
  }
}

module.exports = { listCases, getCase, fileCase, assignOfficer, updateCase, flagCase, addConsultation, escalateCase, getNotifications, markNotificationRead };
