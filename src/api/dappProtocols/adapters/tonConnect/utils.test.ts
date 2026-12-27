import { toBase64Address } from '../../../chains/ton/util/tonCore';
import { getTransferPayloadDanger } from './index';

const SIGNER = `0:${'5'.repeat(64)}`;
const OTHER = `0:${'6'.repeat(64)}`;

function startAuction(beneficiaryAddress: string) {
  return {
    type: 'teleitem:start-auction' as const,
    queryId: 0n,
    nftAddress: `0:${'1'.repeat(64)}`,
    beneficiaryAddress,
    initialMinBid: 2_000_000_000n,
    maxBid: 0n,
    minBidStep: 5,
    minExtendTime: 3600,
    duration: 86400,
  };
}

describe('getTransferPayloadDanger', () => {
  it('marks an unknown payload unknown, not dangerous', () => {
    expect(getTransferPayloadDanger({ type: 'unknown', base64: 'AA==' }, SIGNER))
      .toEqual({ isUnknown: true, isDangerous: false });
  });

  it('does not flag a start-auction that pays the signer', () => {
    expect(getTransferPayloadDanger(
      startAuction(toBase64Address(SIGNER, true, 'mainnet')),
      SIGNER,
    )).toEqual({ isUnknown: false, isDangerous: false });
  });

  it('marks a start-auction whose beneficiary is not the signer dangerous, as it pays a third party', () => {
    expect(getTransferPayloadDanger(startAuction(OTHER), SIGNER)).toEqual({
      isUnknown: false, isDangerous: true, dangerTitle: '$auction_third_party_proceeds',
    });
  });

  it('marks a start-auction unknown when the signer address is missing', () => {
    expect(getTransferPayloadDanger(startAuction(SIGNER))).toEqual({ isUnknown: true, isDangerous: false });
  });

  it('does not flag a first-bid deploy that pays Fragment', () => {
    expect(getTransferPayloadDanger({
      type: 'teleitem:deploy',
      tokenName: 'alice',
      beneficiaryAddress: OTHER,
      initialMinBid: 2_000_000_000n,
      maxBid: 0n,
      minBidStep: 5,
      minExtendTime: 3600,
      duration: 86400,
    }, SIGNER)).toEqual({ isUnknown: false, isDangerous: false });
  });
});
