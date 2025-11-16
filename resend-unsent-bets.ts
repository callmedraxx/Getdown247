import "dotenv/config";
import { getBetStore, getChatSubscriptionStore } from "./src/storage";
import { credentialManager } from "./src/services/credentialManager";
import { mainTelegramBotService, angelTelegramBotService } from "./src/services/telegram";
import { BetRecord } from "./src/types/bet";
import { MAIN_TELEGRAM_BOT_TOKEN, ANGELS_TELEGRAM_BOT_TOKEN } from "./src/config/env";

async function resendUnsentBets() {
  console.log("🔄 Resending unsent bets...\n");

  try {
    // Initialize services
    await credentialManager.init();
    
    // Initialize bot services manually (without launching to avoid hanging)
    console.log("Initializing telegram bot services (without launching)...");
    
    // Initialize main bot
    console.log("   Initializing main bot...");
    const mainChatStore = getChatSubscriptionStore("main");
    await mainChatStore.init();
    const mainChatIds = await mainChatStore.listChatIds();
    
    // Load chat IDs into main bot service
    for (const chatId of mainChatIds) {
      (mainTelegramBotService as any).chatSubscriptions.add(chatId);
    }
    
    if (mainChatIds.length > 0) {
      console.log(`      ✓ Loaded ${mainChatIds.length} chat subscription(s)`);
    }
    
    // Ensure main bot instance exists (but don't launch it)
    if (!(mainTelegramBotService as any).bot && MAIN_TELEGRAM_BOT_TOKEN) {
      const Telegraf = require("telegraf").Telegraf;
      (mainTelegramBotService as any).bot = new Telegraf(MAIN_TELEGRAM_BOT_TOKEN);
      (mainTelegramBotService as any).launched = true; // Mark as launched to allow sending
      console.log("      ✓ Bot instance created (skipping launch for resend script)");
    } else if ((mainTelegramBotService as any).bot) {
      console.log("      ✓ Bot instance already exists");
    } else {
      console.warn("      ⚠️ MAIN_TELEGRAM_BOT_TOKEN not set - main bot notifications will fail");
    }
    
    // Initialize angel bot
    console.log("   Initializing angel bot...");
    const angelChatStore = getChatSubscriptionStore("angels");
    await angelChatStore.init();
    const angelChatIds = await angelChatStore.listChatIds();
    
    // Load chat IDs into angel bot service
    for (const chatId of angelChatIds) {
      (angelTelegramBotService as any).chatSubscriptions.add(chatId);
    }
    
    if (angelChatIds.length > 0) {
      console.log(`      ✓ Loaded ${angelChatIds.length} chat subscription(s)`);
    }
    
    // Ensure angel bot instance exists (but don't launch it)
    if (!(angelTelegramBotService as any).bot && ANGELS_TELEGRAM_BOT_TOKEN) {
      const Telegraf = require("telegraf").Telegraf;
      (angelTelegramBotService as any).bot = new Telegraf(ANGELS_TELEGRAM_BOT_TOKEN);
      (angelTelegramBotService as any).launched = true; // Mark as launched to allow sending
      console.log("      ✓ Bot instance created (skipping launch for resend script)");
    } else if ((angelTelegramBotService as any).bot) {
      console.log("      ✓ Bot instance already exists");
    } else {
      console.warn("      ⚠️ ANGELS_TELEGRAM_BOT_TOKEN not set - angel bot notifications will fail");
    }
    
    console.log();

    // Get unsent bets
    const betStore = getBetStore("main");
    await betStore.init();
    const allUnsentBets = await betStore.getUnsentBets();

    // Filter out bets with credentialUsername "Jlokm"
    const unsentBets = allUnsentBets.filter(
      (bet) => bet.credentialUsername !== "Jlokm"
    );

    const filteredCount = allUnsentBets.length - unsentBets.length;
    if (filteredCount > 0) {
      console.log(`Filtered out ${filteredCount} bet(s) with credentialUsername "Jlokm"\n`);
    }

    console.log(`Found ${unsentBets.length} unsent bet(s) to resend\n`);

    if (unsentBets.length === 0) {
      console.log("✅ No unsent bets to resend");
      return;
    }

    // Process each unsent bet
    for (let i = 0; i < unsentBets.length; i++) {
      const record = unsentBets[i];
      
      // Get credential for this bet
      const credential = await credentialManager.getCredential(record.credentialUsername);
      if (!credential) {
        console.warn(`⚠️ Credential not found for ${record.credentialUsername}, skipping bet ${record.ticketNumber}`);
        continue;
      }

      const descriptionPreview = Array.isArray(record.bet.DetailDescription)
        ? `${record.bet.DetailDescription.length} leg(s)`
        : record.bet.DetailDescription.substring(0, 50);

      console.log(`📤 Resending notification ${i + 1}/${unsentBets.length} for Ticket #${record.ticketNumber} (${descriptionPreview}...)`);

      // Send notification via main bot
      try {
        await (mainTelegramBotService as any).broadcastNewBet(record, credential);
        console.log(`   ✓ Main bot notification sent successfully`);
      } catch (error) {
        console.error(`   ❌ Error sending main bot notification:`, error instanceof Error ? error.message : String(error));
      }

      // Send notification via angel bot
      try {
        await (angelTelegramBotService as any).broadcastNewBet(record, credential);
        console.log(`   ✓ Angel bot notification sent successfully\n`);
      } catch (error) {
        console.error(`   ❌ Error sending angel bot notification:`, error instanceof Error ? error.message : String(error));
        console.log();
      }

      // Small delay between notifications to avoid rate limiting
      await new Promise(resolve => setTimeout(resolve, 2000));
    }

    console.log("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
    console.log("\n✅ Resend completed!");
    console.log(`   Processed ${unsentBets.length} bet(s)`);

  } catch (error) {
    console.error("\n❌ Resend failed:", error);
    process.exit(1);
  }
}

// Run the resend
resendUnsentBets()
  .then(() => {
    console.log("\n✨ Resend script finished");
    process.exit(0);
  })
  .catch((error) => {
    console.error("\n💥 Resend script crashed:", error);
    process.exit(1);
  });

