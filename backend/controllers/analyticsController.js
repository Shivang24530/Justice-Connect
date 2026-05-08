const db = require('../db/pool');

async function dashboardStats(req, res) {
  const { role, roleID } = req.user;
  try {
    let stats = {};

    if (role === 'survivor') {
      const [[totals]] = await db.query(`
        SELECT COUNT(*) AS total,
               SUM(Status='Pending Action') AS pending,
               SUM(Status='Under Investigation') AS investigating,
               SUM(Status='Resolved') AS resolved
        FROM \`Case\` WHERE VictimID=?`, [roleID]);
      const [[trust]] = await db.query('SELECT TrustScore FROM Survivor WHERE SurvivorID=?', [roleID]);
      const [recentCases] = await db.query(`
        SELECT c.CaseID, c.Status, c.Progress_Pct, c.Location,
               IFNULL(o.Name,'Unassigned') AS OfficerName
        FROM \`Case\` c LEFT JOIN Officer o ON c.AssignedOfficer=o.BadgeNumber
        WHERE c.VictimID=? ORDER BY c.CaseID DESC LIMIT 5`, [roleID]);
      stats = { ...totals, trustScore: trust?.TrustScore ?? 0, recentCases };

    } else if (role === 'police') {
      const [[totals]] = await db.query(`
        SELECT COUNT(*) AS total,
               SUM(Status='Pending Action') AS pending,
               SUM(Status='Under Investigation') AS investigating,
               SUM(Status='Resolved') AS resolved
        FROM \`Case\` WHERE AssignedOfficer=?`, [roleID]);
      const [recentCases] = await db.query(`
        SELECT c.CaseID, c.Status, c.Progress_Pct, c.Location
        FROM \`Case\` c WHERE c.AssignedOfficer=? ORDER BY c.CaseID DESC LIMIT 5`, [roleID]);
      const [[fl]] = await db.query('SELECT COUNT(*) AS cnt FROM Flags_Spam WHERE OfficerID=?', [roleID]);
      stats = { ...totals, flagsGiven: fl.cnt, recentCases };

    } else {
      // ngo / lawyer — full stats
      const [[totals]]  = await db.query(`SELECT COUNT(*) AS total, SUM(Status='Pending Action') AS pending, SUM(Status='Under Investigation') AS investigating, SUM(Status='Resolved') AS resolved FROM \`Case\``);
      const [[surv]]    = await db.query('SELECT COUNT(*) AS cnt FROM Survivor');
      const [[offCount]]= await db.query('SELECT COUNT(*) AS cnt FROM Officer');
      const [[flags]]   = await db.query('SELECT COUNT(*) AS cnt FROM Flags_Spam');
      const [[avgTrust]]= await db.query('SELECT ROUND(AVG(TrustScore),1) AS avg FROM Survivor');

      // Q: Cases by location (hotspot analysis)
      const [byLocation] = await db.query(`
        SELECT Location, COUNT(*) AS cnt FROM \`Case\` GROUP BY Location ORDER BY cnt DESC LIMIT 6`);

      // Q: Officer performance
      const [topOfficers] = await db.query(`
        SELECT o.Name, o.BadgeNumber, COUNT(c.CaseID) AS caseCount,
               SUM(c.Status='Resolved') AS resolved
        FROM Officer o LEFT JOIN \`Case\` c ON c.AssignedOfficer=o.BadgeNumber
        GROUP BY o.BadgeNumber ORDER BY caseCount DESC LIMIT 5`);

      // Q: Stalled cases (investigating but low progress)
      const [delayed] = await db.query(`
        SELECT c.CaseID, c.Location, c.Status, c.Progress_Pct,
               IFNULL(o.Name,'Unassigned') AS OfficerName
        FROM \`Case\` c LEFT JOIN Officer o ON c.AssignedOfficer=o.BadgeNumber
        WHERE c.Status != 'Resolved' AND c.Progress_Pct < 30
        ORDER BY c.CaseID ASC LIMIT 5`);

      // Q: Recent spam flags with trust scores
      const [recentFlags] = await db.query(`
        SELECT f.CaseID, f.Reason, f.FlagDate, o.Name AS OfficerName, s.TrustScore
        FROM Flags_Spam f
        JOIN Officer o ON f.OfficerID=o.BadgeNumber
        JOIN \`Case\` c ON c.CaseID=f.CaseID
        JOIN Survivor s ON s.SurvivorID=c.VictimID
        ORDER BY f.FlagDate DESC LIMIT 5`);

      stats = {
        ...totals,
        survivors: surv.cnt,
        officers: offCount.cnt,
        flags: flags.cnt,
        avgTrust: avgTrust.avg,
        byLocation,
        topOfficers,
        delayed,
        recentFlags
      };
    }

    res.json({ success: true, data: stats });
  } catch (err) {
    res.status(500).json({ success: false, msg: err.message });
  }
}

async function listOfficers(req, res) {
  try {
    const [rows] = await db.query(`
      SELECT o.BadgeNumber, o.Name, o.Rank, o.Precinct,
             COUNT(c.CaseID) AS activeCases
      FROM Officer o
      LEFT JOIN \`Case\` c ON c.AssignedOfficer=o.BadgeNumber AND c.Status != 'Resolved'
      GROUP BY o.BadgeNumber ORDER BY o.Name`);
    res.json({ success: true, data: rows });
  } catch (err) {
    res.status(500).json({ success: false, msg: err.message });
  }
}

async function listSurvivors(req, res) {
  const { role } = req.user;
  if (!['ngo', 'lawyer'].includes(role))
    return res.status(403).json({ success: false, msg: 'Access denied' });
  try {
    // Q: Survivor trust score distribution
    const [rows] = await db.query(`
      SELECT s.SurvivorID, s.TrustScore,
             COUNT(DISTINCT c.CaseID) AS totalCases,
             SUM(c.Status='Resolved') AS resolvedCases,
             COUNT(DISTINCT f.OfficerID) AS flagCount
      FROM Survivor s
      LEFT JOIN \`Case\` c ON c.VictimID=s.SurvivorID
      LEFT JOIN Flags_Spam f ON f.CaseID=c.CaseID
      GROUP BY s.SurvivorID ORDER BY s.TrustScore ASC`);
    res.json({ success: true, data: rows });
  } catch (err) {
    res.status(500).json({ success: false, msg: err.message });
  }
}

async function auditReport(req, res) {
  const { role } = req.user;
  if (role !== 'ngo') return res.status(403).json({ success: false, msg: 'NGO only' });
  try {
    // Q1: Unassigned cases
    const [unassigned] = await db.query(`
      SELECT c.CaseID, c.Location, c.Status, c.Progress_Pct
      FROM \`Case\` c WHERE c.AssignedOfficer IS NULL ORDER BY c.CaseID`);

    // Q2: Stalled investigations
    const [stalled] = await db.query(`
      SELECT c.CaseID, c.Location, c.Status, c.Progress_Pct,
             IFNULL(o.Name,'Unassigned') AS OfficerName
      FROM \`Case\` c LEFT JOIN Officer o ON c.AssignedOfficer=o.BadgeNumber
      WHERE c.Status='Under Investigation' AND c.Progress_Pct < 40`);

    // Q3: High-flag survivors
    const [highFlags] = await db.query(`
      SELECT s.SurvivorID, s.TrustScore, COUNT(f.OfficerID) AS flagCount
      FROM Survivor s
      JOIN \`Case\` c ON c.VictimID=s.SurvivorID
      JOIN Flags_Spam f ON f.CaseID=c.CaseID
      GROUP BY s.SurvivorID HAVING flagCount >= 1
      ORDER BY flagCount DESC`);

    // Q4: Officer workload
    const [officerLoad] = await db.query(`
      SELECT o.Name, o.BadgeNumber, o.Rank, o.Precinct,
             SUM(c.Status='Under Investigation') AS activeLoad,
             SUM(c.Status='Resolved') AS resolved,
             COUNT(c.CaseID) AS total
      FROM Officer o LEFT JOIN \`Case\` c ON c.AssignedOfficer=o.BadgeNumber
      GROUP BY o.BadgeNumber ORDER BY activeLoad DESC`);

    // Q5: NGO tracked cases (uses Tracks junction table)
    const [trackedByNGO] = await db.query(`
      SELECT ng.OrgName, COUNT(t.CaseID) AS trackedCases,
             SUM(c.Status='Resolved') AS resolved
      FROM Legal_NGO ng
      JOIN Tracks t ON t.LicenseID=ng.LicenseID
      JOIN \`Case\` c ON c.CaseID=t.CaseID
      GROUP BY ng.LicenseID ORDER BY trackedCases DESC`);

    res.json({ success: true, data: { unassigned, stalled, highFlags, officerLoad, trackedByNGO } });
  } catch (err) {
    res.status(500).json({ success: false, msg: err.message });
  }
}

module.exports = { dashboardStats, listOfficers, listSurvivors, auditReport };
