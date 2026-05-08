-- ============================================================
-- JusticeConnect v2 Migration (CORRECTED for actual schema)
-- Safe to run on your EXISTING database.
-- Uses IF NOT EXISTS everywhere — fully idempotent.
-- DO NOT drop the database first. Run this on top of existing schema.
-- ============================================================

USE JusticeConnect;

-- ── 1. Users table (new — for JWT authentication) ────────────────────────────
CREATE TABLE IF NOT EXISTS Users (
    UserID       INT AUTO_INCREMENT PRIMARY KEY,
    FullName     VARCHAR(120) NOT NULL,
    Email        VARCHAR(120) NOT NULL UNIQUE,
    PasswordHash VARCHAR(255) NOT NULL,
    Role         ENUM('survivor','police','lawyer','ngo') NOT NULL,
    CreatedAt    DATETIME DEFAULT NOW()
);

-- ── 2. Link existing tables to Users via new UserID column ───────────────────
ALTER TABLE Survivor
    ADD COLUMN IF NOT EXISTS UserID INT NULL,
    ADD COLUMN IF NOT EXISTS IsAnonymous TINYINT(1) DEFAULT 0;

ALTER TABLE Officer
    ADD COLUMN IF NOT EXISTS UserID INT NULL;

-- Legal_NGO uses LicenseID (not NGOID) — adding UserID link
ALTER TABLE Legal_NGO
    ADD COLUMN IF NOT EXISTS UserID INT NULL;

-- ── 3. Lawyer table (new — for individual lawyer accounts) ───────────────────
CREATE TABLE IF NOT EXISTS Lawyer (
    LawyerID  INT AUTO_INCREMENT PRIMARY KEY,
    Name      VARCHAR(120) NOT NULL,
    BarNumber VARCHAR(50),
    UserID    INT NULL,
    FOREIGN KEY (UserID) REFERENCES Users(UserID)
);

-- ── 4. IsAnonymous flag on Case ───────────────────────────────────────────────
ALTER TABLE `Case`
    ADD COLUMN IF NOT EXISTS IsAnonymous TINYINT(1) DEFAULT 0;

-- ── 5. Case_Log — timeline/audit trail per case ───────────────────────────────
CREATE TABLE IF NOT EXISTS Case_Log (
    LogID     INT AUTO_INCREMENT PRIMARY KEY,
    CaseID    INT NOT NULL,
    Action    VARCHAR(100) NOT NULL,
    ActorRole VARCHAR(50),
    Note      TEXT,
    LogDate   DATETIME DEFAULT NOW(),
    INDEX idx_caselog_case (CaseID),
    FOREIGN KEY (CaseID) REFERENCES `Case`(CaseID) ON DELETE CASCADE
);

-- ── 6. Evidence_Upload — web app file uploads ─────────────────────────────────
-- NOTE: Your existing Evidence table has a composite PK (EvidenceID, CaseID)
-- tied to officer collection. This separate table handles web-uploaded files
-- so your original Evidence table is untouched.
CREATE TABLE IF NOT EXISTS Evidence_Upload (
    UploadID    INT AUTO_INCREMENT PRIMARY KEY,
    CaseID      INT NOT NULL,
    FileName    VARCHAR(255) NOT NULL,
    FilePath    VARCHAR(255) NOT NULL,
    FileType    VARCHAR(100),
    FileSize    INT,
    Description TEXT,
    UploadedBy  VARCHAR(50),
    UploadDate  DATETIME DEFAULT NOW(),
    INDEX idx_evup_case (CaseID),
    FOREIGN KEY (CaseID) REFERENCES `Case`(CaseID) ON DELETE CASCADE
);

-- ── 7. Consultation — lawyer remarks per case ─────────────────────────────────
CREATE TABLE IF NOT EXISTS Consultation (
    ConsultID   INT AUTO_INCREMENT PRIMARY KEY,
    CaseID      INT NOT NULL,
    LawyerID    INT,
    Remarks     TEXT,
    ConsultDate DATETIME DEFAULT NOW(),
    INDEX idx_consult_case (CaseID),
    FOREIGN KEY (CaseID) REFERENCES `Case`(CaseID) ON DELETE CASCADE
);

-- ── 8. Notification — per-user notifications ──────────────────────────────────
CREATE TABLE IF NOT EXISTS Notification (
    NotifID   INT AUTO_INCREMENT PRIMARY KEY,
    UserID    INT NOT NULL,
    Message   TEXT NOT NULL,
    IsRead    TINYINT(1) DEFAULT 0,
    CreatedAt DATETIME DEFAULT NOW(),
    INDEX idx_notif_user (UserID),
    FOREIGN KEY (UserID) REFERENCES Users(UserID) ON DELETE CASCADE
);

-- ── 9. Re-apply your original 3 triggers exactly as written ──────────────────

DROP TRIGGER IF EXISTS trg_flag_spam_reduce_trust;
DELIMITER $$
CREATE TRIGGER trg_flag_spam_reduce_trust
AFTER INSERT ON Flags_Spam
FOR EACH ROW
BEGIN
    DECLARE v_victim INT;
    SELECT VictimID INTO v_victim
    FROM `Case`
    WHERE CaseID = NEW.CaseID;
    UPDATE Survivor
    SET TrustScore = GREATEST(0, TrustScore - 20)
    WHERE SurvivorID = v_victim;
END$$
DELIMITER ;

DROP TRIGGER IF EXISTS trg_auto_close_resolved_case;
DELIMITER $$
CREATE TRIGGER trg_auto_close_resolved_case
BEFORE UPDATE ON `Case`
FOR EACH ROW
BEGIN
    IF NEW.Status = 'Resolved' THEN
        SET NEW.Progress_Pct = 100;
    END IF;
END$$
DELIMITER ;

DROP TRIGGER IF EXISTS trg_prevent_low_trust_filing;
DELIMITER $$
CREATE TRIGGER trg_prevent_low_trust_filing
BEFORE INSERT ON Files
FOR EACH ROW
BEGIN
    DECLARE v_trust INT;
    SELECT TrustScore INTO v_trust
    FROM Survivor
    WHERE SurvivorID = NEW.SurvivorID;
    IF v_trust <= 0 THEN
        SIGNAL SQLSTATE '45000'
        SET MESSAGE_TEXT = 'Filing blocked: Survivor TrustScore is 0 due to repeated spam flags.';
    END IF;
END$$
DELIMITER ;

-- ── 10. New trigger — auto-log every case status change ───────────────────────
DROP TRIGGER IF EXISTS trg_log_status_change;
DELIMITER $$
CREATE TRIGGER trg_log_status_change
AFTER UPDATE ON `Case`
FOR EACH ROW
BEGIN
    IF OLD.Status != NEW.Status THEN
        INSERT INTO Case_Log (CaseID, Action, ActorRole, Note, LogDate)
        VALUES (
            NEW.CaseID,
            CONCAT('Status: ', OLD.Status, ' -> ', NEW.Status),
            'system',
            'Automatic trigger log on status change',
            NOW()
        );
    END IF;
END$$
DELIMITER ;

-- ── 11. Confirm ───────────────────────────────────────────────────────────────
SELECT 'Migration complete.' AS Result;
SHOW TABLES;
