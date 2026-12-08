#!/usr/bin/env python3
# Compares on-chain runtime bytecode with a local forge artifact, ignoring constructor-set immutables.
# Usage (from contracts/ after `forge build`):
#   python3 ../tools/verify-deployment.py <address> out/x402BatchSettlement.sol/x402BatchSettlement.json
import json,sys,subprocess
addr,art=sys.argv[1],sys.argv[2]
a=json.load(open(art))['deployedBytecode']
local=bytes.fromhex(a['object'][2:])
onchain=bytes.fromhex(subprocess.check_output(['cast','code',addr,'--rpc-url','https://rpc-test.qday.info']).decode().strip()[2:])
mask=set()
for refs in (a.get('immutableReferences') or {}).values():
    for r in refs: mask.update(range(r['start'],r['start']+r['length']))
diff=[i for i in range(len(local)) if i not in mask and local[i]!=onchain[i]]
print(addr, 'len_equal=',len(local)==len(onchain),'immutable_bytes_masked=',len(mask),'differing_non_immutable_bytes=',len(diff))
