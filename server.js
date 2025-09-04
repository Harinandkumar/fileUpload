// Load environment variables from .env file
require('dotenv').config();

const express = require("express");
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const mongoose = require("mongoose");
const archiver = require("archiver");

const app = express();
const PORT = process.env.PORT || 3000;

// MongoDB connection
const MONGODB_URI = process.env.MONGODB_URI;
if (!MONGODB_URI) {
  console.error("❌ MONGODB_URI environment variable is not set!");
  process.exit(1);
}
mongoose.connect(MONGODB_URI)
  .then(() => console.log("✅ Connected to MongoDB"))
  .catch(err => console.error("❌ MongoDB connection error:", err));

// Mongoose Schema for code submissions
const submissionSchema = new mongoose.Schema({
  name: { type: String, required: true },
  rollNo: { type: String, required: true, unique: true },
  batch: { type: String, required: true },
  fileName: { type: String, required: true },
  fileType: { type: String, required: true },
  codeContent: { type: String, required: true },
  originalFileName: { type: String, required: true },
  submittedAt: { type: Date, default: Date.now },
  status: { type: String, enum: ['active', 'deleted'], default: 'active' }
});

const Submission = mongoose.model('Submission', submissionSchema);

// Settings schema for admin controls
const settingsSchema = new mongoose.Schema({
  key: { type: String, required: true, unique: true },
  value: { type: mongoose.Schema.Types.Mixed, required: true }
});

const Settings = mongoose.model('Settings', settingsSchema);

// Initialize settings
async function initializeSettings() {
  try {
    const acceptingSubmissions = await Settings.findOne({ key: 'acceptingSubmissions' });
    if (!acceptingSubmissions) {
      await Settings.create({ key: 'acceptingSubmissions', value: true });
    }
  } catch (error) {
    console.error("Error initializing settings:", error);
  }
}

// Parse form bodies
app.use(express.urlencoded({ extended: true }));
app.use(express.json());

// Serve static files
app.use(express.static(__dirname));

// Multer configuration for memory storage (we'll extract code content)
const storage = multer.memoryStorage();
const upload = multer({ 
  storage,
  fileFilter: (req, file, cb) => {
    const allowedTypes = ['.c', '.cpp', '.cc', '.cxx'];
    const ext = path.extname(file.originalname).toLowerCase();
    if (allowedTypes.includes(ext)) {
      cb(null, true);
    } else {
      cb(new Error('Only C/C++ files are allowed (.c, .cpp, .cc, .cxx)'), false);
    }
  },
  limits: {
    fileSize: 5 * 1024 * 1024 // 5MB limit
  }
});

// Helper function to get settings
async function getSetting(key, defaultValue = null) {
  try {
    const setting = await Settings.findOne({ key });
    return setting ? setting.value : defaultValue;
  } catch (error) {
    console.error("Error getting setting:", error);
    return defaultValue;
  }
}

// Helper function to set settings
async function setSetting(key, value) {
  try {
    await Settings.findOneAndUpdate(
      { key },
      { value },
      { upsert: true, new: true }
    );
  } catch (error) {
    console.error("Error setting setting:", error);
  }
}

// -------------------- Upload route --------------------
app.post("/upload", async (req, res) => {
  try {
    const acceptingSubmissions = await getSetting('acceptingSubmissions', true);
    if (!acceptingSubmissions) {
      return res.send("❌ Submissions are CLOSED by Admin.");
    }

    upload.single("codefile")(req, res, async (err) => {
      if (err) {
        if (err.message.includes('Only C/C++ files')) {
          return res.send("❌ Only C/C++ files are allowed (.c, .cpp, .cc, .cxx)");
        }
        return res.send("❌ Upload error: " + err.message);
      }
      
      if (!req.file) return res.send("❌ No file uploaded");

      const { name, rollno, batch } = req.body;
      if (!name || !rollno || !batch) {
        return res.send("❌ All fields are required");
      }

      // Extract file extension and determine file type
      const ext = path.extname(req.file.originalname).toLowerCase();
      const fileType = ext === '.c' ? 'c' : 'cpp';
      
      // Convert buffer to string (code content)
      const codeContent = req.file.buffer.toString('utf8');

      // Check if roll number already exists
      const existingSubmission = await Submission.findOne({ rollNo: rollno, status: 'active' });
      
      if (existingSubmission) {
        // Update existing submission
        existingSubmission.name = name;
        existingSubmission.batch = batch;
        existingSubmission.fileName = `${rollno}.${fileType}`;
        existingSubmission.fileType = fileType;
        existingSubmission.codeContent = codeContent;
        existingSubmission.originalFileName = req.file.originalname;
        existingSubmission.submittedAt = new Date();
        
        await existingSubmission.save();
        
        res.send(`
          ✅ File updated successfully!<br>
          Name: ${escapeHtml(name)}<br>
          Roll No: ${escapeHtml(rollno)}<br>
          Batch: ${escapeHtml(batch)}<br>
          File Type: ${fileType.toUpperCase()}<br>
          Submitted At: ${new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}<br>
          <a href="/view-code/${rollno}" target="_blank">👁 View Code</a>
        `);
      } else {
        // Create new submission
        const newSubmission = new Submission({
          name,
          rollNo: rollno,
          batch,
          fileName: `${rollno}.${fileType}`,
          fileType,
          codeContent,
          originalFileName: req.file.originalname
        });
        
        await newSubmission.save();
        
        res.send(`
          ✅ File uploaded successfully!<br>
          Name: ${escapeHtml(name)}<br>
          Roll No: ${escapeHtml(rollno)}<br>
          Batch: ${escapeHtml(batch)}<br>
          File Type: ${fileType.toUpperCase()}<br>
          Submitted At: ${new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}<br>
          <a href="/view-code/${rollno}" target="_blank">👁 View Code</a>
        `);
      }
    });
  } catch (error) {
    console.error("Upload error:", error);
    res.send("❌ Server error occurred");
  }
});

// -------------------- Check duplicate --------------------
app.get("/check-file", async (req, res) => {
  try {
    const rollno = (req.query.rollno || "").trim();
    if (!rollno) return res.json({ exists: false });
    
    const submission = await Submission.findOne({ rollNo: rollno, status: 'active' });
    return res.json({ exists: !!submission });
  } catch (error) {
    console.error("Check file error:", error);
    return res.json({ exists: false });
  }
});

// -------------------- View code route --------------------
app.get("/view-code/:rollno", async (req, res) => {
  try {
    const rollno = req.params.rollno;
    const submission = await Submission.findOne({ rollNo: rollno, status: 'active' });
    
    if (!submission) {
      return res.send("❌ No submission found for this roll number");
    }

    res.send(`
      <!DOCTYPE html>
      <html>
      <head>
        <title>Code View - ${submission.rollNo}</title>
        <style>
          body { font-family: 'Courier New', monospace; margin: 20px; background: #f5f5f5; }
          .container { background: white; padding: 20px; border-radius: 8px; box-shadow: 0 2px 10px rgba(0,0,0,0.1); }
          .header { background: #2575fc; color: white; padding: 15px; border-radius: 5px; margin-bottom: 20px; }
          .code-block { background: #f8f8f8; border: 1px solid #ddd; border-radius: 5px; padding: 15px; overflow-x: auto; }
          pre { margin: 0; white-space: pre-wrap; word-wrap: break-word; }
          .info { margin-bottom: 15px; }
          .info span { font-weight: bold; color: #333; }
        </style>
      </head>
      <body>
        <div class="container">
          <div class="header">
            <h2>📄 Code Submission - ${escapeHtml(submission.rollNo)}</h2>
          </div>
          <div class="info">
            <p><span>Name:</span> ${escapeHtml(submission.name)}</p>
            <p><span>Roll No:</span> ${escapeHtml(submission.rollNo)}</p>
            <p><span>Batch:</span> ${escapeHtml(submission.batch)}</p>
            <p><span>File:</span> ${escapeHtml(submission.originalFileName)}</p>
            <p><span>Type:</span> ${submission.fileType.toUpperCase()}</p>
            <p><span>Submitted:</span> ${submission.submittedAt.toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}</p>
          </div>
          <div class="code-block">
            <pre><code>${escapeHtml(submission.codeContent)}</code></pre>
          </div>
        </div>
      </body>
      </html>
    `);
  } catch (error) {
    console.error("View code error:", error);
    res.send("❌ Error retrieving code");
  }
});

// -------------------- Admin login --------------------
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "admin123";
app.get("/admin", (req, res) => {
  res.send(`
    <h2>Admin Login</h2>
    <form method="post" action="/admin">
      <input type="password" name="password" placeholder="Enter Admin Password" required>
      <button type="submit">Login</button>
    </form>
  `);
});

app.post("/admin", (req, res) => {
  if (req.body.password === ADMIN_PASSWORD) return res.redirect("/admin/dashboard");
  res.send("❌ Wrong password!");
});

// -------------------- Admin dashboard --------------------
app.get("/admin/dashboard", async (req, res) => {
  try {
    const acceptingSubmissions = await getSetting('acceptingSubmissions', true);
    const submissions = await Submission.find({ status: 'active' }).sort({ submittedAt: -1 });
    const total = submissions.length;

    // Batch-wise statistics
    const batchStats = {};
    submissions.forEach(sub => {
      if (!batchStats[sub.batch]) {
        batchStats[sub.batch] = { count: 0, c: 0, cpp: 0 };
      }
      batchStats[sub.batch].count++;
      batchStats[sub.batch][sub.fileType]++;
    });

    const batchLabels = Object.keys(batchStats);
    const batchValues = Object.values(batchStats).map(stat => stat.count);
    const cValues = Object.values(batchStats).map(stat => stat.c);
    const cppValues = Object.values(batchStats).map(stat => stat.cpp);

    let rows = submissions.map((sub, i) => `
      <tr>
        <td>${i + 1}</td>
        <td>${escapeHtml(sub.name)}</td>
        <td>${escapeHtml(sub.rollNo)}</td>
        <td>${escapeHtml(sub.batch)}</td>
        <td>${sub.fileType.toUpperCase()}</td>
        <td><a href="/view-code/${sub.rollNo}" target="_blank">👁 View Code</a></td>
        <td>${sub.submittedAt.toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}</td>
        <td><a class="delete-btn" href="/admin/delete?rollno=${encodeURIComponent(sub.rollNo)}" onclick="return confirm('Delete this submission?')">🗑 Delete</a></td>
      </tr>
    `).join("");

    res.send(`
    <!DOCTYPE html>
    <html>
    <head>
      <title>Admin Dashboard</title>
      <script src="https://cdn.jsdelivr.net/npm/chart.js"></script>
      <style>
        body {font-family: Arial;background: linear-gradient(135deg, #6a11cb, #2575fc);margin:0;padding:0;display:flex;justify-content:center;align-items:flex-start;min-height:100vh;}
        .container {background:#fff;margin:30px;padding:25px;border-radius:12px;box-shadow:0 8px 20px rgba(0,0,0,0.2);width:95%;max-width:1200px;}
        table{width:100%;border-collapse:collapse;margin-top:15px;max-height:400px;overflow-y:auto;display:block;}
        thead, tbody {display:table;width:100%;table-layout:fixed;}
        th,td{border:1px solid #ddd;padding:10px;text-align:center;font-size:12px;}
        th{background:#2575fc;color:#fff;position:sticky;top:0;}
        tr:nth-child(even){background:#f9f9f9;}
        button,.btn{background:#2575fc;color:#fff;border:none;padding:8px 14px;margin:5px;border-radius:6px;font-weight:bold;cursor:pointer;text-decoration:none;}
        .btn:hover,button:hover{background:#1a5bd9;}
        .delete-btn{background:#e74c3c;color:#fff;padding:6px 10px;border-radius:6px;text-decoration:none;}
        .stats {display: flex; gap: 20px; margin: 20px 0;}
        .stat-card {background: #f8f9fa; padding: 15px; border-radius: 8px; text-align: center; flex: 1;}
        .stat-number {font-size: 24px; font-weight: bold; color: #2575fc;}
        .chart-container {margin: 20px 0; display: flex; gap: 20px;}
        .chart {flex: 1; background: #f8f9fa; padding: 15px; border-radius: 8px;}
      </style>
    </head>
    <body>
      <div class="container">
        <h2>📊 Admin Dashboard - Code Submissions</h2>
        <p>Status: <b>${acceptingSubmissions ? "✅ OPEN" : "⛔ CLOSED"}</b></p>
        
        <div class="stats">
          <div class="stat-card">
            <div class="stat-number">${total}</div>
            <div>Total Submissions</div>
          </div>
          <div class="stat-card">
            <div class="stat-number">${submissions.filter(s => s.fileType === 'c').length}</div>
            <div>C Files</div>
          </div>
          <div class="stat-card">
            <div class="stat-number">${submissions.filter(s => s.fileType === 'cpp').length}</div>
            <div>C++ Files</div>
          </div>
        </div>
        
        <form method="post" action="/admin/toggle">
          <button type="submit">${acceptingSubmissions ? "Close Submissions" : "Open Submissions"}</button>
        </form>
        
        <h3>🔍 Search by Roll No</h3>
        <form method="get" action="/admin/search">
          <input type="text" name="rollno" placeholder="Enter Roll No" required>
          <button type="submit">Search</button>
        </form>

        <h3>📂 All Submissions</h3>
        <table>
          <thead>
            <tr><th>#</th><th>Name</th><th>Roll No</th><th>Batch</th><th>Type</th><th>Code</th><th>DateTime</th><th>Action</th></tr>
          </thead>
          <tbody>
            ${rows || "<tr><td colspan='8'>No submissions yet</td></tr>"}
          </tbody>
        </table>

        <div class="chart-container">
          <div class="chart">
            <h4>Submissions by Batch</h4>
            <canvas id="batchChart"></canvas>
          </div>
          <div class="chart">
            <h4>C vs C++ Files</h4>
            <canvas id="typeChart"></canvas>
          </div>
        </div>
        
        <br>
        <a class="btn" href="/admin/export">📊 Export CSV</a>
        <a class="btn" href="/admin/export-zip">📦 Export ZIP</a>
        <a class="btn" href="/">⬅ Back</a>
      </div>
      <script>
        // Batch chart
        const ctx1 = document.getElementById('batchChart').getContext('2d');
        new Chart(ctx1, {
          type: 'bar',
          data: {
            labels: ${JSON.stringify(batchLabels)},
            datasets: [{
              label: 'Total Submissions',
              data: ${JSON.stringify(batchValues)},
              backgroundColor: '#36a2eb'
            }]
          },
          options: {scales: {y: {beginAtZero: true}}}
        });

        // Type chart
        const ctx2 = document.getElementById('typeChart').getContext('2d');
        new Chart(ctx2, {
          type: 'doughnut',
          data: {
            labels: ['C Files', 'C++ Files'],
            datasets: [{
              data: [${submissions.filter(s => s.fileType === 'c').length}, ${submissions.filter(s => s.fileType === 'cpp').length}],
              backgroundColor: ['#ff6384', '#36a2eb']
            }]
          }
        });
      </script>
    </body>
    </html>
    `);
  } catch (error) {
    console.error("Admin dashboard error:", error);
    res.send("❌ Error loading dashboard");
  }
});

// -------------------- Toggle submissions --------------------
app.post("/admin/toggle", async (req, res) => {
  try {
    const currentStatus = await getSetting('acceptingSubmissions', true);
    await setSetting('acceptingSubmissions', !currentStatus);
    res.redirect("/admin/dashboard");
  } catch (error) {
    console.error("Toggle error:", error);
    res.redirect("/admin/dashboard");
  }
});

// -------------------- Search by roll no --------------------
app.get("/admin/search", async (req, res) => {
  try {
    const rollno = (req.query.rollno || "").trim();
    if (!rollno) return res.send("❌ Enter roll number.");
    
    const submission = await Submission.findOne({ rollNo: rollno, status: 'active' });
    if (submission) {
      res.send(`
        <h2>🔍 Search Result</h2>
        <p><b>Name:</b> ${escapeHtml(submission.name)}</p>
        <p><b>Roll No:</b> ${escapeHtml(submission.rollNo)}</p>
        <p><b>Batch:</b> ${escapeHtml(submission.batch)}</p>
        <p><b>File Type:</b> ${submission.fileType.toUpperCase()}</p>
        <p><b>Original File:</b> ${escapeHtml(submission.originalFileName)}</p>
        <p><b>Code:</b> <a href="/view-code/${submission.rollNo}" target="_blank">View Code</a></p>
        <p><b>Submitted At:</b> ${submission.submittedAt.toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}</p>
        <br><a href="/admin/dashboard">⬅ Back</a>
      `);
    } else {
      res.send(`❌ No record for Roll No: ${escapeHtml(rollno)}<br><a href="/admin/dashboard">⬅ Back</a>`);
    }
  } catch (error) {
    console.error("Search error:", error);
    res.send("❌ Error searching");
  }
});

// -------------------- Delete submission --------------------
app.get("/admin/delete", async (req, res) => {
  try {
    const rollno = (req.query.rollno || "").trim();
    if (!rollno) return res.send("❌ No Roll No provided.");
    
    const submission = await Submission.findOne({ rollNo: rollno, status: 'active' });
    if (!submission) return res.send("❌ Not found<br><a href='/admin/dashboard'>Back</a>");
    
    // Soft delete by changing status
    submission.status = 'deleted';
    await submission.save();
    
    res.send(`✅ Deleted Roll No: ${escapeHtml(rollno)}<br><a href="/admin/dashboard">Back</a>`);
  } catch (error) {
    console.error("Delete error:", error);
    res.send("❌ Error deleting submission");
  }
});

// -------------------- Export data (CSV) --------------------
app.get("/admin/export", async (req, res) => {
  try {
    const submissions = await Submission.find({ status: 'active' }).sort({ submittedAt: -1 });
    
    // Create Excel-like data
    const data = submissions.map(sub => ({
      'Name': sub.name,
      'Roll No': sub.rollNo,
      'Batch': sub.batch,
      'File Type': sub.fileType.toUpperCase(),
      'Original File': sub.originalFileName,
      'Submitted At': sub.submittedAt.toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }),
      'Code Length': sub.codeContent.length
    }));

    // Create CSV content
    const headers = Object.keys(data[0] || {}).join(',');
    const rows = data.map(row => Object.values(row).map(val => `"${val}"`).join(','));
    const csvContent = [headers, ...rows].join('\n');

    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename="code_submissions.csv"');
    res.send(csvContent);
  } catch (error) {
    console.error("Export error:", error);
    res.send("❌ Error exporting data");
  }
});

// -------------------- Export data (ZIP) --------------------
app.get("/admin/export-zip", async (req, res) => {
  try {
    const submissions = await Submission.find({ status: 'active' }).sort({ batch: 1, rollNo: 1 });
    
    if (submissions.length === 0) {
      return res.send("❌ No submissions found to export");
    }

    // Set headers for ZIP download
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="all_submissions.zip"');

    // Create archiver instance
    const archive = archiver('zip', {
      zlib: { level: 9 } // Maximum compression
    });

    // Handle archive events
    archive.on('error', (err) => {
      console.error('Archive error:', err);
      res.status(500).send('Error creating archive');
    });

    // Pipe archive to response
    archive.pipe(res);

    // Group submissions by batch
    const batchGroups = {};
    submissions.forEach(sub => {
      if (!batchGroups[sub.batch]) {
        batchGroups[sub.batch] = [];
      }
      batchGroups[sub.batch].push(sub);
    });

    // Add files to archive organized by batch and roll number
    for (const [batch, batchSubmissions] of Object.entries(batchGroups)) {
      for (const submission of batchSubmissions) {
        // Create folder structure: Batch_2023/RollNo_12345/
        const folderPath = `Batch_${batch}/RollNo_${submission.rollNo}/`;
        
        // Determine file extension based on file type
        const fileExtension = submission.fileType === 'c' ? '.c' : '.cpp';
        const fileName = `${submission.rollNo}${fileExtension}`;
        
        // Add the code file to the archive
        archive.append(submission.codeContent, { 
          name: `${folderPath}${fileName}`,
          date: submission.submittedAt
        });

        // Add a metadata file with submission details
        const metadata = {
          name: submission.name,
          rollNo: submission.rollNo,
          batch: submission.batch,
          fileType: submission.fileType.toUpperCase(),
          originalFileName: submission.originalFileName,
          submittedAt: submission.submittedAt.toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }),
          codeLength: submission.codeContent.length
        };

        archive.append(JSON.stringify(metadata, null, 2), { 
          name: `${folderPath}submission_info.json`,
          date: submission.submittedAt
        });
      }
    }

    // Add a summary file at the root
    const summary = {
      totalSubmissions: submissions.length,
      batches: Object.keys(batchGroups).length,
      batchBreakdown: Object.entries(batchGroups).map(([batch, subs]) => ({
        batch,
        count: subs.length,
        cFiles: subs.filter(s => s.fileType === 'c').length,
        cppFiles: subs.filter(s => s.fileType === 'cpp').length
      })),
      exportDate: new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })
    };

    archive.append(JSON.stringify(summary, null, 2), { 
      name: 'export_summary.json'
    });

    // Finalize the archive
    await archive.finalize();

  } catch (error) {
    console.error("ZIP Export error:", error);
    res.status(500).send("❌ Error creating ZIP export");
  }
});

// Helper function to escape HTML
function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g,"&amp;").replace(/</g,"&lt;")
    .replace(/>/g,"&gt;").replace(/"/g,"&quot;");
}

// Initialize settings and start server
initializeSettings().then(() => {
  app.listen(PORT, () => console.log(`🚀 Server running at http://localhost:${PORT}`));
});