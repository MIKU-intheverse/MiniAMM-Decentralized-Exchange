// Compiles all contracts using the `solc` npm package directly (its
// compiler binary ships inside the npm package itself, so it needs no
// network access at compile time). This sidesteps Hardhat's built-in
// compile task, which otherwise tries to download the compiler from
// binaries.soliditylang.org on every fresh machine/CI run.
//
// Output: one JSON file per contract in ./artifacts-manual/<Name>.json
// containing { abi, bytecode }, in a shape that's trivial to feed into
// ethers.ContractFactory(abi, bytecode, signer).

const fs = require("fs");
const path = require("path");
const solc = require("solc");

const CONTRACTS_DIR = path.join(__dirname, "..", "contracts");
const OUTPUT_DIR = path.join(__dirname, "..", "artifacts-manual");

function findSolidityFiles(dir) {
  let results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results = results.concat(findSolidityFiles(full));
    } else if (entry.name.endsWith(".sol")) {
      results.push(full);
    }
  }
  return results;
}

function resolveImport(importPath) {
  // node_modules-style imports (e.g. "@openzeppelin/contracts/...")
  const candidates = [
    path.join(__dirname, "..", "node_modules", importPath),
    path.join(CONTRACTS_DIR, importPath),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return { contents: fs.readFileSync(candidate, "utf8") };
    }
  }
  return { error: `File not found: ${importPath}` };
}

function main() {
  const solFiles = findSolidityFiles(CONTRACTS_DIR);
  const sources = {};
  for (const file of solFiles) {
    const key = path.relative(path.join(__dirname, ".."), file);
    sources[key] = { content: fs.readFileSync(file, "utf8") };
  }

  const input = {
    language: "Solidity",
    sources,
    settings: {
      optimizer: { enabled: true, runs: 200 },
      viaIR: true,
      outputSelection: {
        "*": {
          "*": ["abi", "evm.bytecode.object"],
        },
      },
    },
  };

  const output = JSON.parse(
    solc.compile(JSON.stringify(input), {
      import: (importPath) => resolveImport(importPath),
    })
  );

  let hadError = false;
  if (output.errors) {
    for (const err of output.errors) {
      if (err.severity === "error") {
        hadError = true;
        console.error(err.formattedMessage);
      } else {
        console.warn(err.formattedMessage);
      }
    }
  }
  if (hadError) {
    process.exit(1);
  }

  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  let count = 0;
  for (const [fileName, contracts] of Object.entries(output.contracts)) {
    for (const [contractName, contractData] of Object.entries(contracts)) {
      const artifact = {
        contractName,
        sourceFile: fileName,
        abi: contractData.abi,
        bytecode: "0x" + contractData.evm.bytecode.object,
      };
      fs.writeFileSync(
        path.join(OUTPUT_DIR, `${contractName}.json`),
        JSON.stringify(artifact, null, 2)
      );
      count++;
    }
  }
  console.log(`Compiled ${count} contract artifacts into ${OUTPUT_DIR}`);
}

main();
