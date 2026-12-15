// Local macOS builds only. Keep the signing key in the login keychain, outside the checkout.
import { execFileSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import signMacApp from "../packages/desktop/scripts/mac-sign.js";

const home = homedir();
const pin = path.join(home, "Library/Application Support/Paseo Review Signing/identity.sha1");
const keychain = path.join(home, "Library/Keychains/login.keychain-db");
const name = "Paseo Review Local Code Signing";
const bundle = "sh.paseo.review";
const [action, app] = process.argv.slice(2);

function signingIdentity() {
  const hash = readFileSync(pin, "utf8").trim().toUpperCase();
  if (!/^[A-F0-9]{40}$/.test(hash)) throw new Error("Invalid Paseo Review signing fingerprint");
  const cert = new X509Certificate(
    execFileSync("/usr/bin/security", ["find-certificate", "-c", name, "-p", keychain]),
  );
  const identities = execFileSync(
    "/usr/bin/security",
    ["find-identity", "-p", "codesigning", keychain],
    { encoding: "utf8" },
  );
  // Self-signed local identities need no system-wide trust. Check the pinned certificate,
  // its validity dates and the associated private key instead of selecting by name.
  if (
    cert.fingerprint.replaceAll(":", "") !== hash ||
    Date.now() < Date.parse(cert.validFrom) ||
    Date.now() >= Date.parse(cert.validTo) ||
    !identities.includes(hash + ' "' + name + '"')
  ) {
    throw new Error(
      "Pinned Paseo Review signing identity missing, changed or expired. Build stopped.",
    );
  }
  return hash;
}

function identifier(target) {
  return execFileSync(
    "/usr/bin/plutil",
    ["-extract", "CFBundleIdentifier", "raw", path.join(target, "Contents/Info.plist")],
    { encoding: "utf8" },
  ).trim();
}

function verifyIdentity(target, id, hash) {
  const rule = 'identifier "' + id + '" and certificate leaf = H"' + hash.toLowerCase() + '"';
  execFileSync("/usr/bin/codesign", ["--verify", "--strict", "-R=" + rule, target]);
  const dr = execFileSync("/usr/bin/codesign", ["-dr-", target], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (dr.trim() !== "designated => " + rule)
    throw new Error("Unexpected designated requirement: " + target);
}

async function main() {
  const hash = signingIdentity();
  if (action === "check") return;
  if (
    !["full", "web", "verify"].includes(action) ||
    !app ||
    !path.isAbsolute(app) ||
    identifier(app) !== bundle
  )
    throw new Error("Expected full, web or verify and the absolute path of a Paseo Review bundle");
  if (action !== "verify" && app === path.join(home, "Applications/Paseo Review.app"))
    throw new Error("Only sign a staging copy");
  if (action === "full") {
    const build = path.resolve(import.meta.dirname, "../packages/desktop/build");
    await signMacApp({
      app,
      identity: hash,
      keychain,
      identityValidation: false,
      platform: "darwin",
      preAutoEntitlements: false,
      preEmbedProvisioningProfile: false,
      optionsForFile: (file) => ({
        hardenedRuntime: false,
        timestamp: "none",
        entitlements: path.join(
          build,
          file === app ? "entitlements.mac.plist" : "entitlements.mac.inherit.plist",
        ),
      }),
    });
  } else if (action === "web") {
    execFileSync(
      "/usr/bin/codesign",
      [
        "--force",
        "--sign",
        hash,
        "--keychain",
        keychain,
        "--timestamp=none",
        "--preserve-metadata=identifier,entitlements,flags",
        app,
      ],
      { stdio: "inherit" },
    );
  }
  execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", app]);
  verifyIdentity(app, bundle, hash);
  const frameworks = path.join(app, "Contents/Frameworks");
  for (const file of readdirSync(frameworks).filter((entry) => entry.endsWith(".app"))) {
    const target = path.join(frameworks, file);
    const id = identifier(target);
    if (!/^sh\.paseo\.review\.helper(\.[A-Za-z0-9-]+)?$/.test(id))
      throw new Error("Unexpected helper: " + id);
    verifyIdentity(target, id, hash);
  }
  console.log("Verified pinned Paseo Review app and helper signatures.");
}

await main();
