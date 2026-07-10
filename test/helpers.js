const fs = require("fs");
const path = require("path");
const { ethers } = require("hardhat");

const ARTIFACTS_DIR = path.join(__dirname, "..", "artifacts-manual");

function loadArtifact(name) {
  const file = path.join(ARTIFACTS_DIR, `${name}.json`);
  if (!fs.existsSync(file)) {
    throw new Error(`Artifact not found: ${file}. Did you run "node scripts/compile.js"?`);
  }
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

async function deploy(name, args = [], signer) {
  const artifact = loadArtifact(name);
  const factory = new ethers.ContractFactory(artifact.abi, artifact.bytecode, signer);
  const contract = await factory.deploy(...args);
  await contract.waitForDeployment();
  return contract;
}

function attach(name, address, signer) {
  const artifact = loadArtifact(name);
  return new ethers.Contract(address, artifact.abi, signer);
}

module.exports = { loadArtifact, deploy, attach };
