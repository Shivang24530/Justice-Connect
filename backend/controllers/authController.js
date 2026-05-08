const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const db = require('../db/pool');
const { signToken } = require('../middleware/auth');

async function register(req, res) {
  const { fullName, email, password, role, badgeNumber, ngoName, barNumber } = req.body;

  if (!fullName || !email || !password || !role)
    return res.status(400).json({ success: false, msg: 'All fields required' });

  const ALLOWED = ['survivor', 'police', 'lawyer', 'ngo'];
  if (!ALLOWED.includes(role))
    return res.status(400).json({ success: false, msg: 'Invalid role' });

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const [existing] = await conn.query('SELECT UserID FROM Users WHERE Email=?', [email]);
    if (existing.length) {
      await conn.rollback();
      return res.status(409).json({ success: false, msg: 'Email already registered' });
    }

    const hash = await bcrypt.hash(password, 12);
    const [ur] = await conn.query(
      'INSERT INTO Users (FullName, Email, PasswordHash, Role) VALUES (?,?,?,?)',
      [fullName, email, hash, role]
    );
    const userID = ur.insertId;

    let roleID = null;
    let trustScore = null;

    if (role === 'survivor') {
      const encrypted = crypto.createHash('sha256').update(fullName.trim()).digest('hex');
      const [mx] = await conn.query('SELECT MAX(SurvivorID) AS m FROM Survivor');
      const newSID = (mx[0].m || 100) + 1;
      await conn.query(
        'INSERT INTO Survivor (SurvivorID, EncryptedIdentity, TrustScore, UserID) VALUES (?,?,100,?)',
        [newSID, encrypted, userID]
      );
      roleID = newSID;
      trustScore = 100;

    } else if (role === 'police') {
      if (!badgeNumber) {
        await conn.rollback();
        return res.status(400).json({ success: false, msg: 'Badge number required for police' });
      }
      // Check badge exists in Officer table
      const [offRow] = await conn.query('SELECT BadgeNumber FROM Officer WHERE BadgeNumber=?', [badgeNumber]);
      if (!offRow.length) {
        // Insert new officer record
        await conn.query(
          'INSERT INTO Officer (BadgeNumber, Name, UserID) VALUES (?,?,?)',
          [badgeNumber, fullName, userID]
        );
      } else {
        await conn.query('UPDATE Officer SET UserID=? WHERE BadgeNumber=?', [userID, badgeNumber]);
      }
      roleID = badgeNumber;

    } else if (role === 'lawyer') {
      const [lr] = await conn.query(
        'INSERT INTO Lawyer (Name, BarNumber, UserID) VALUES (?,?,?)',
        [fullName, barNumber || null, userID]
      );
      roleID = lr.insertId;

    } else if (role === 'ngo') {
      // Legal_NGO uses LicenseID (INT PRIMARY KEY) — get next ID
      const [mx] = await conn.query('SELECT MAX(LicenseID) AS m FROM Legal_NGO');
      const newLID = (mx[0].m || 900) + 1;
      await conn.query(
        'INSERT INTO Legal_NGO (LicenseID, OrgName, VerifiedStatus, UserID) VALUES (?,?,?,?)',
        [newLID, ngoName || fullName, 'Pending', userID]
      );
      roleID = newLID;
    }

    await conn.commit();
    const token = signToken({ userID, role, roleID, fullName, trustScore });
    res.json({ success: true, msg: 'Account created', data: { token, role, fullName, roleID, trustScore } });

  } catch (err) {
    await conn.rollback();
    console.error('[Auth] Register error:', err);
    if (err.code === 'ER_DUP_ENTRY')
      return res.status(409).json({ success: false, msg: 'Duplicate badge number or identity' });
    res.status(500).json({ success: false, msg: err.message });
  } finally {
    conn.release();
  }
}

async function login(req, res) {
  const { email, password } = req.body;
  if (!email || !password)
    return res.status(400).json({ success: false, msg: 'Email and password required' });

  try {
    const [users] = await db.query('SELECT * FROM Users WHERE Email=?', [email]);
    if (!users.length) return res.status(401).json({ success: false, msg: 'Invalid credentials' });

    const user = users[0];
    const valid = await bcrypt.compare(password, user.PasswordHash);
    if (!valid) return res.status(401).json({ success: false, msg: 'Invalid credentials' });

    let roleID = null, trustScore = null;

    if (user.Role === 'survivor') {
      const [r] = await db.query('SELECT SurvivorID, TrustScore FROM Survivor WHERE UserID=?', [user.UserID]);
      if (r.length) { roleID = r[0].SurvivorID; trustScore = r[0].TrustScore; }
    } else if (user.Role === 'police') {
      const [r] = await db.query('SELECT BadgeNumber FROM Officer WHERE UserID=?', [user.UserID]);
      if (r.length) roleID = r[0].BadgeNumber;
    } else if (user.Role === 'lawyer') {
      const [r] = await db.query('SELECT LawyerID FROM Lawyer WHERE UserID=?', [user.UserID]);
      if (r.length) roleID = r[0].LawyerID;
    } else if (user.Role === 'ngo') {
      const [r] = await db.query('SELECT LicenseID FROM Legal_NGO WHERE UserID=?', [user.UserID]);
      if (r.length) roleID = r[0].LicenseID;
    }

    const token = signToken({ userID: user.UserID, role: user.Role, roleID, fullName: user.FullName, trustScore });
    res.json({ success: true, data: { token, role: user.Role, fullName: user.FullName, roleID, trustScore } });
  } catch (err) {
    res.status(500).json({ success: false, msg: err.message });
  }
}

async function me(req, res) {
  try {
    const [r] = await db.query(
      'SELECT UserID, FullName, Email, Role, CreatedAt FROM Users WHERE UserID=?',
      [req.user.userID]
    );
    if (!r.length) return res.status(404).json({ success: false, msg: 'User not found' });
    res.json({ success: true, data: r[0] });
  } catch (err) {
    res.status(500).json({ success: false, msg: err.message });
  }
}

module.exports = { register, login, me };
