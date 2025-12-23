const express = require('express');
const bodyParser = require('body-parser');
const fs = require('fs');
const nodemailer = require('nodemailer');
const { v4: uuidv4 } = require('uuid');

const app = express();
app.use(bodyParser.json());
app.use(bodyParser.urlencoded({ extended: true }));

const PORT = process.env.PORT || 3000;
const DB_FILE = './submissions.json';
const BLOCKED_IPS_FILE = './blocked_ips.json';
const CONFIG_FILE = './config.json';

const MAX_SUBMISSIONS_PER_IP = 5; // Max allowed per IP
const MAX_TOTAL_SUBMISSIONS = 100; // Hard total submission limit
const DELAY_MS = 5 * 60 * 1000; // 5 minutes

// Email configuration
const EMAIL_CONFIG = {
  from: 'muhammadansari.pk02@gmail.com',
  to: 'muhammadansari.pk12@gmail.com',
  service: 'gmail',
  auth: {
    user: 'muhammadansari.pk02@gmail.com',
    pass: 'akmv mmwj hchk ffxd' // Replace with your app password
  }
};

const transporter = nodemailer.createTransport({
  service: EMAIL_CONFIG.service,
  auth: EMAIL_CONFIG.auth
});

// --- Load/Save functions ---
function loadSubmissions() {
  if (!fs.existsSync(DB_FILE)) return [];
  try { return JSON.parse(fs.readFileSync(DB_FILE)); } catch { return []; }
}
function saveSubmissions(submissions) {
  fs.writeFileSync(DB_FILE, JSON.stringify(submissions, null, 2));
}

function loadBlockedIps() {
  if (!fs.existsSync(BLOCKED_IPS_FILE)) return [];
  try { return JSON.parse(fs.readFileSync(BLOCKED_IPS_FILE)); } catch { return []; }
}
function saveBlockedIps(blockedIps) {
  fs.writeFileSync(BLOCKED_IPS_FILE, JSON.stringify(blockedIps, null, 2));
}

function loadConfig() {
  if (!fs.existsSync(CONFIG_FILE)) return { blockingEnabled: false, emailSentAt100: false };
  try { return JSON.parse(fs.readFileSync(CONFIG_FILE)); } catch { return { blockingEnabled: false, emailSentAt100: false }; }
}
function saveConfig(config) {
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2));
}

// --- Send email notification ---
async function sendEmailNotification(totalCount) {
  const blockedIps = loadBlockedIps();

  let blockedIpsHtml = '<p><strong>No IPs are currently blocked.</strong></p>';
  if (blockedIps.length > 0) {
    blockedIpsHtml = `<ul>`;
    blockedIps.forEach(blocked => {
      const ip = typeof blocked === 'string' ? blocked : blocked.ip;
      blockedIpsHtml += `<li>${ip}</li>`;
    });
    blockedIpsHtml += `</ul>`;
  }

  const mailOptions = {
    from: EMAIL_CONFIG.from,
    to: EMAIL_CONFIG.to,
    subject: `⚠️ Form Submission Limit Reached: ${totalCount} Total Submissions`,
    html: `
      <h2>Form Submission Limit Reached</h2>
      <p>Total submissions: ${totalCount}</p>
      <p>Blocked IPs: ${blockedIps.length}</p>
      ${blockedIpsHtml}
    `
  };

  try {
    await transporter.sendMail(mailOptions);
    console.log(`📧 Email sent successfully to ${EMAIL_CONFIG.to}`);
    return true;
  } catch (error) {
    console.error(`📧 Email sending failed: ${error.message}`);
    return false;
  }
}

// --- Form submission route ---
app.post('/ghl/form', async (req, res) => {
  const formData = req.body;
  const ip = formData.ip || 'unknown';
  const submissions = loadSubmissions();
  const blockedIps = loadBlockedIps();
  const config = loadConfig();
  const totalSubmissions = submissions.length;

  // --- HARD TOTAL SUBMISSION LIMIT ---
  if (totalSubmissions >= MAX_TOTAL_SUBMISSIONS) {
    console.log(`🚫 BLOCKED: Total submissions limit reached (${totalSubmissions}/${MAX_TOTAL_SUBMISSIONS})`);
    return res.status(403).json({
      error: "Submission limit reached",
      message: `The form has reached the maximum number of total submissions (${MAX_TOTAL_SUBMISSIONS}) and is now blocked.`,
      totalSubmissions: totalSubmissions,
      maxAllowed: MAX_TOTAL_SUBMISSIONS,
      blocked: true
    });
  }

  // --- Check if IP is permanently blocked ---
  const isBlocked = blockedIps.some(b => (typeof b === 'string' ? b === ip : b.ip === ip));
  if (isBlocked) {
    console.log(`🚫 BLOCKED ATTEMPT: IP ${ip} is permanently blocked`);
    return res.status(403).json({ error: "IP Blocked", message: "This IP address is permanently blocked." });
  }

  // --- Check per-IP submission limit ---
  const ipSubmissions = submissions.filter(s => s.ip === ip);
  if (ipSubmissions.length >= MAX_SUBMISSIONS_PER_IP) {
    // Add IP to blocked list
    const blockedInfo = { ip, blockedAt: new Date().toISOString(), submissionCount: ipSubmissions.length, reason: 'Max submissions reached' };
    blockedIps.push(blockedInfo);
    saveBlockedIps(blockedIps);

    console.log(`🚫 BLOCKED IP: ${ip} (${ipSubmissions.length}/${MAX_SUBMISSIONS_PER_IP} submissions reached)`);

    return res.status(403).json({ 
      error: "IP Blocked", 
      message: `This IP has reached the maximum submissions limit (${MAX_SUBMISSIONS_PER_IP}).`, 
      blocked: true 
    });
  }

  // --- 5-minute delay check ---
  if (ipSubmissions.length > 0) {
    const lastSubmission = ipSubmissions[ipSubmissions.length - 1];
    const now = Date.now();
    if (now - lastSubmission.timestamp < DELAY_MS) {
      const remainingMs = DELAY_MS - (now - lastSubmission.timestamp);
      const remainingSeconds = Math.ceil(remainingMs / 1000);
      const minutes = Math.floor(remainingSeconds / 60);
      const seconds = remainingSeconds % 60;
      return res.status(429).json({ error: "Too soon", message: `Please wait ${minutes}m ${seconds}s before submitting again.` });
    }
  }

  // --- Accept submission ---
  const newSubmission = { id: uuidv4(), ip, timestamp: Date.now(), ...formData };
  submissions.push(newSubmission);
  saveSubmissions(submissions);

  console.log(`✅ Submission accepted from IP: ${ip}. Total submissions: ${submissions.length}`);

  // --- Send email if total reached MAX_TOTAL_SUBMISSIONS ---
  if (submissions.length === MAX_TOTAL_SUBMISSIONS && !config.emailSentAt100) {
    const sent = await sendEmailNotification(submissions.length);
    if (sent) {
      config.emailSentAt100 = true;
      saveConfig(config);
    }
  }

  res.send("Form received and approved!");
});

// --- Status route ---
app.get('/status', (req, res) => {
  const config = loadConfig();
  const submissions = loadSubmissions();
  const blockedIps = loadBlockedIps();
  res.json({
    totalSubmissions: submissions.length,
    maxTotalSubmissions: MAX_TOTAL_SUBMISSIONS,
    blockingEnabled: config.blockingEnabled,
    blockedIPsCount: blockedIps.length,
    blockedIPs: blockedIps
  });
});

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
