// Deploys Factory + Router to whatever network Hardhat is pointed at.
// Uses the same manually-compiled artifacts as the test suite (see
// scripts/compile.js and test/helpers.js) so it works without Hardhat's
// own compiler downloader.
const { ethers } = require("hardhat");
const { deploy } = require("../test/helpers");

async function main() {
  const [deployer] = await ethers.getSigners();
  console.log("Deploying with account:", deployer.address);

  const factory = await deploy("Factory", [], deployer);
  console.log("Factory deployed to:", await factory.getAddress());

  const router = await deploy("Router", [await factory.getAddress()], deployer);
  console.log("Router deployed to:", await router.getAddress());

  console.log("\nDone. Save these addresses if deploying to a persistent network.");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
