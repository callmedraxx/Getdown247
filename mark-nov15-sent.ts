import "dotenv/config";
import { getBetStore } from "./src/storage";

async function markNovember15BetsAsSent() {
  console.log("📅 Marking November 15th, 2025 bets as notification sent...\n");

  try {
    const betStore = getBetStore("main");
    await betStore.init();

    // Get all bets from November 15th, 2025
    const nov15Start = new Date("2025-11-15T00:00:00.000Z");
    const nov15End = new Date("2025-11-15T23:59:59.999Z");

    const bets = await betStore.getAllBets({
      createdAtAfter: nov15Start,
      createdAtBefore: nov15End,
    });

    console.log(`Found ${bets.length} bet(s) from November 15th, 2025\n`);

    if (bets.length === 0) {
      console.log("✅ No bets found for November 15th");
      return;
    }

    // Mark each bet as notification sent
    let markedCount = 0;
    for (const bet of bets) {
      try {
        await betStore.markNotificationSent(bet.credentialUsername, bet.ticketNumber);
        markedCount++;
      } catch (error) {
        console.error(
          `❌ Failed to mark bet ${bet.ticketNumber} as sent:`,
          error instanceof Error ? error.message : String(error)
        );
      }
    }

    console.log("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
    console.log("\n✅ Marking completed!");
    console.log(`   Marked ${markedCount}/${bets.length} bet(s) as notification sent`);

  } catch (error) {
    console.error("\n❌ Marking failed:", error);
    process.exit(1);
  }
}

// Run the script
markNovember15BetsAsSent()
  .then(() => {
    console.log("\n✨ Script finished");
    process.exit(0);
  })
  .catch((error) => {
    console.error("\n💥 Script crashed:", error);
    process.exit(1);
  });

