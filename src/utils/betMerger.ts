import { OpenBet } from "../types/bet";

/**
 * Merges parlay bets (same TicketNumber, different DetailDescription) into a single bet
 * with DetailDescription as an array containing all legs
 */
export function mergeParlayBets(bets: OpenBet[]): OpenBet[] {
  if (bets.length === 0) {
    return [];
  }

  // Group bets by TicketNumber
  const groupedByTicket = new Map<number, OpenBet[]>();
  
  for (const bet of bets) {
    const existing = groupedByTicket.get(bet.TicketNumber) || [];
    existing.push(bet);
    groupedByTicket.set(bet.TicketNumber, existing);
  }

  const merged: OpenBet[] = [];

  for (const [ticketNumber, ticketBets] of groupedByTicket.entries()) {
    if (ticketBets.length === 1) {
      // Single bet, no merging needed
      merged.push(ticketBets[0]);
    } else {
      // Multiple bets with same ticket number = parlay bet
      // Merge them into one bet with array of DetailDescription
      const firstBet = ticketBets[0];
      
      // Collect all unique DetailDescription values
      // Note: bets from API always have string DetailDescription, but we handle both for safety
      const detailDescriptions: string[] = ticketBets.map(b => 
        typeof b.DetailDescription === 'string' ? b.DetailDescription : b.DetailDescription[0]
      );
      const detailDescriptionLangs: string[] = ticketBets.map(b => 
        typeof b.DetailDescriptionLang === 'string' ? b.DetailDescriptionLang : b.DetailDescriptionLang[0]
      );
      
      // Collect all GameDateTime values (each leg may have different game time)
      const gameDateTimes: string[] = ticketBets.map(b => 
        typeof b.GameDateTime === 'string' ? b.GameDateTime : b.GameDateTime[0]
      );
      
      // Collect all RotationNumbers (flatten and deduplicate)
      const allRotationNumbers = new Set<number>();
      ticketBets.forEach(b => {
        b.RotationNumbers.forEach(rn => allRotationNumbers.add(rn));
      });

      const mergedBet: OpenBet = {
        ...firstBet,
        DetailDescription: detailDescriptions,
        DetailDescriptionLang: detailDescriptionLangs,
        GameDateTime: gameDateTimes.length === 1 ? gameDateTimes[0] : gameDateTimes,
        RotationNumbers: Array.from(allRotationNumbers).sort((a, b) => a - b),
      };

      merged.push(mergedBet);
    }
  }

  return merged;
}

