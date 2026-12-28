// Creates a stage BTC deposit address through real WDK packages, with a
// throwaway seed: WDK core + the EVM wallet + this protocol, as a wallet would.
//
//   yarn workspace @lombard.finance/sdk-wdk build
//   yarn workspace @lombard.finance/sdk-wdk prototype
/* global console */
import WDK from '@tetherto/wdk';
import WalletManagerEvm from '@tetherto/wdk-wallet-evm';

import { LombardSdaProtocol } from '../dist/index.js';

const ENV = 'stage';
const SEPOLIA_RPC = 'https://ethereum-sepolia-rpc.publicnode.com';

const wdk = new WDK(WDK.getRandomSeedPhrase())
  .registerWallet('ethereum', WalletManagerEvm, { provider: SEPOLIA_RPC })
  .registerProtocol('ethereum', 'lombard', LombardSdaProtocol, { env: ENV });

const account = await wdk.getAccount('ethereum', 0);

let signatures = 0;
const sign = account.sign.bind(account);
account.sign = (message) => {
  signatures += 1;
  return sign(message);
};

const sda = account.getSdaProtocol('lombard');

console.log('account', await account.getAddress());

const routes = await sda.getSupportedRoutes();

// One address per route the API lists, all under a single sign-in.
for (const route of routes) {
  const [deposit] = await sda.createDepositAddress({
    sourceChains: route.sourceChains,
    destinationChain: route.destinationChain,
    outputAsset: route.outputAsset.token,
  });
  console.log(
    `${route.outputAsset.symbol} on ${route.destinationChain}`,
    deposit.address,
  );
}

console.log('signatures', signatures);

wdk.dispose();
