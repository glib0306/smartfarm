// A certificate for HTTPS on the farm LAN (SAD section 13.3, roadmap R1).
//   node server/tools/make-cert.js [--out server/certs] [--name farm-server] [--years 5]
// Windows makes the certificate offline (PowerShell New-SelfSignedCertificate; Windows 10 / Server 2016 or later; the files
// can be made on such a computer and copied to the farm server). It is valid for this computer's name, its LAN IPv4
// addresses, localhost and 127.0.0.1, and is written as:
//   server.pfx        the certificate with its private key, for the server (HTTPS_PFX); keep it on the server only
//   server.pfx.pass   the random passphrase of server.pfx (read by the server; HTTPS_PASSPHRASE overrides it)
//   server.cer        the certificate without the key, to install on the LAN computers as trusted (see the README)
// The certificate is taken out of the Windows certificate store again; only the files remain. Prints its SHA-256 fingerprint,
// which users can compare with the one the browser shows.
var fs = require('fs');
var os = require('os');
var path = require('path');
var crypto = require('crypto');
var execFile = require('child_process').execFile;

function arg(name, def) { var i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : def; }
var root = path.join(__dirname, '..', '..');
var OUT = path.resolve(arg('out', path.join(root, 'server', 'certs')));
var YEARS = Number(arg('years', 5));
var host = os.hostname();
var names = [arg('name', host), host, 'localhost'].filter(function (n, i, a) { return n && a.indexOf(n) === i; });
var ips = ['127.0.0.1'];
var ifs = os.networkInterfaces();
Object.keys(ifs).forEach(function (k) { ifs[k].forEach(function (a) { if (a.family === 'IPv4' && !a.internal && ips.indexOf(a.address) < 0) ips.push(a.address); }); });

if (process.platform !== 'win32') { console.error('make-cert.js uses Windows PowerShell; on another system make the files with openssl.'); process.exit(1); }
if (!fs.existsSync(OUT)) fs.mkdirSync(OUT, { recursive: true });
var pfx = path.join(OUT, 'server.pfx');
var cer = path.join(OUT, 'server.cer');
var pass = crypto.randomBytes(24).toString('hex');
// names and addresses come from this computer; they are put in quotes for PowerShell
function q(s) { return "'" + String(s).replace(/'/g, "''") + "'"; }
var san = names.map(function (n) { return 'DNS=' + n; }).concat(ips.map(function (ip) { return 'IPAddress=' + ip; })).join('&');
var ps = [
  '$ErrorActionPreference = "Stop"',
  // the names and addresses go into the Subject Alternative Name extension (-DnsName cannot carry IP addresses)
  '$c = New-SelfSignedCertificate -Subject ' + q('CN=' + names[0]) +
    ' -TextExtension @(' + q('2.5.29.17={text}' + san) + ', ' + q('2.5.29.37={text}1.3.6.1.5.5.7.3.1') + ')' +
    ' -CertStoreLocation Cert:\\CurrentUser\\My -KeyExportPolicy Exportable -KeyAlgorithm RSA -KeyLength 2048 -HashAlgorithm SHA256' +
    ' -NotAfter (Get-Date).AddYears(' + YEARS + ') -FriendlyName ' + q('SmartFarm IIMS farm server'),
  '$pw = ConvertTo-SecureString -String ' + q(pass) + ' -AsPlainText -Force',
  'Export-PfxCertificate -Cert $c -FilePath ' + q(pfx) + ' -Password $pw | Out-Null',
  'Export-Certificate -Cert $c -FilePath ' + q(cer) + ' -Type CERT | Out-Null',
  'Remove-Item -Path ("Cert:\\CurrentUser\\My\\" + $c.Thumbprint) -DeleteKey',
  'Write-Output $c.NotAfter.ToString("yyyy-MM-dd")'
].join('; ');

execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, timeout: 120000 }, function (err, stdout, stderr) {
  if (err) { console.error('The certificate could not be made: ' + (String(stderr).trim() || err.message)); process.exit(1); }
  fs.writeFileSync(pfx + '.pass', pass + '\n', { mode: 384 });
  var der = fs.readFileSync(cer);
  var fp = crypto.createHash('sha256').update(der).digest('hex').toUpperCase().match(/.{2}/g).join(':');
  console.log(JSON.stringify({ ok: true, pfx: pfx, cer: cer, names: names, addresses: ips, valid_until: String(stdout).trim(), sha256_fingerprint: fp }, null, 1));
});
