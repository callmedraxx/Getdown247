import * as fs from "fs";
import * as path from "path";
import { mergeParlayBets } from "./src/utils/betMerger";
import { OpenBet, BetRecord } from "./src/types/bet";
import { angelTelegramBotService } from "./src/services/telegram";
import { getChatSubscriptionStore } from "./src/storage";
import { angelCredentialManager } from "./src/services/credentialManager";
import * as betParser from "./src/utils/betParser";

// Disable game time filter for testing with old data
// Override the function before any imports that use it
(betParser as any).isGameTimePast = () => false;

async function testAngelNotifications() {
  console.log("🧪 Starting Angel Bot Notification Test...\n");

  try {
    // Initialize services
    console.log("1. Initializing services...");
    await angelCredentialManager.init();
    
    // Initialize bot service (but skip bot.launch() for testing)
    console.log("   Initializing angel bot service...");
    
    // Initialize chat subscription store manually
    const chatStore = getChatSubscriptionStore("angels");
    await chatStore.init();
    const chatIds = await chatStore.listChatIds();
    
    // Load chat IDs into bot service
    for (const chatId of chatIds) {
      (angelTelegramBotService as any).chatSubscriptions.add(chatId);
    }
    
    // Store original bot instance and launched state to restore later
    const originalBot = (angelTelegramBotService as any).bot;
    const originalLaunched = (angelTelegramBotService as any).launched;
    
    // Check if bot token exists and create bot instance if needed
    const botToken = process.env.ANGELS_TELEGRAM_BOT_TOKEN;
    if (!botToken) {
      console.warn("   ⚠️ ANGELS_TELEGRAM_BOT_TOKEN not set - notifications will be simulated\n");
    } else {
      // Only create a new bot instance if one doesn't exist
      // This allows the test to work without breaking the running bot
      if (!originalBot) {
        const Telegraf = require("telegraf").Telegraf;
        (angelTelegramBotService as any).bot = new Telegraf(botToken);
        (angelTelegramBotService as any).launched = true; // Mark as launched to allow sending
        console.log("   ✓ Bot instance created (skipping launch for test)\n");
      } else {
        console.log("   ✓ Using existing bot instance\n");
      }
    }
    
    // Use specified test chat ID
    console.log("2. Setting up test chat ID...");
    const testChatId = 6634159983;
    console.log(`   ✓ Using test chat ID: ${testChatId}\n`);

    // Read sample data
    console.log("3. Reading sample data from data.json...");
    const dataPath = path.join(__dirname, "data.json");
    const dataContent = fs.readFileSync(dataPath, "utf-8");
    const data = JSON.parse(dataContent);
    const rawBets: OpenBet[] = data.result || [];
    console.log(`   ✓ Loaded ${rawBets.length} raw bet(s)\n`);

    // Merge parlay bets
    console.log("4. Merging parlay bets...");
    const mergedBets = mergeParlayBets(rawBets);
    console.log(`   ✓ Merged into ${mergedBets.length} bet(s) (including parlay merges)\n`);

    // Create a test credential (using first bet's login name or a test username)
    const testUsername = rawBets[0]?.LoginName || "test_user";
    console.log(`5. Using test credential: ${testUsername}\n`);

    // Temporarily override chatSubscriptions to only include test chat ID
    const originalChatSubscriptions = (angelTelegramBotService as any).chatSubscriptions;
    (angelTelegramBotService as any).chatSubscriptions = new Set([testChatId]);
    
    // Override the broadcastNewBet method to skip game time check
    const originalBroadcastNewBet = (angelTelegramBotService as any).broadcastNewBet.bind(angelTelegramBotService);
    (angelTelegramBotService as any).broadcastNewBet = async function(record: BetRecord, credential: any) {
      // Skip game time check for testing
      const notificationKey = `${record.credentialUsername}:${record.ticketNumber}`;
      const now = Date.now();
      const lastNotified = (this as any).notifiedBets.get(notificationKey);
      
      if (lastNotified && (now - lastNotified) < (this as any).NOTIFICATION_DEDUP_WINDOW_MS) {
        const hasPendingRetries = Array.from((this as any).failedNotifications.values()).some(
          (n: any) => n.notificationKey === notificationKey
        );
        if (!hasPendingRetries) {
          console.info(`[${this.scope}] Skipping duplicate notification for bet ${record.ticketNumber}`);
          return;
        }
      }
      
      (this as any).notifiedBets.set(notificationKey, now);
      
      // Clean up old entries
      const cutoff = now - (this as any).NOTIFICATION_DEDUP_WINDOW_MS;
      for (const [key, timestamp] of (this as any).notifiedBets.entries()) {
        if (timestamp < cutoff) {
          (this as any).notifiedBets.delete(key);
        }
      }
      for (const [key, timestamp] of (this as any).successfulChatNotifications.entries()) {
        if (timestamp < cutoff) {
          (this as any).successfulChatNotifications.delete(key);
        }
      }
      
      const bet = record.bet;
      const placedDate = require("./src/utils/betParser").formatPlacedDate(bet.PlacedDate);
      const gameDate = require("./src/utils/betParser").formatGameDate(bet.GameDateTime);
      
      const detailDescriptions = Array.isArray(bet.DetailDescription)
        ? bet.DetailDescription
        : [bet.DetailDescription];
      
      const isParlay = detailDescriptions.length > 1;
      const headerDesc = bet.HeaderDescription;
      const parsedDescriptions = detailDescriptions.map((desc: string) => 
        require("./src/utils/betParser").parseBetDescription(desc)
      );
      
      const descriptionLines: string[] = [headerDesc];
      
      if (isParlay) {
        parsedDescriptions.forEach((parsed: any, index: number) => {
          const legNum = index + 1;
          const legDesc = parsed.rotationNumber || parsed.odds
            ? `${parsed.rotationNumber ? `[${parsed.rotationNumber}] ` : ""}${parsed.playerOrTeamName}${parsed.odds ? ` ${parsed.odds}` : ""}`
            : parsed.playerOrTeamName || detailDescriptions[index];
          descriptionLines.push(`Leg ${legNum}: ${legDesc}`);
        });
      } else {
        const parsed = parsedDescriptions[0];
        const singleDesc = parsed.rotationNumber || parsed.odds
          ? `${parsed.rotationNumber ? `[${parsed.rotationNumber}] ` : ""}${parsed.playerOrTeamName}${parsed.odds ? ` ${parsed.odds}` : ""}`
          : parsed.playerOrTeamName || detailDescriptions[0];
        descriptionLines.push(singleDesc);
      }
      
      const message = [
        `🎯 *NEW OPEN BET DETECTED*`,
        `━━━━━━━━━━━━━━━━━━━━`,
        ``,
        `👤 *Account:* \`${credential.username}\``,
        `🎫 *Ticket #${bet.TicketNumber}*${isParlay ? ` (${detailDescriptions.length}-Leg Parlay)` : ''}`,
        ``,
        `📅 *Placed:* ${placedDate}`,
        `⏰ *Game Date:* ${gameDate}`,
        ``,
        `📋 *Description:*`,
        `\`\`\``,
        ...descriptionLines,
        `\`\`\``,
        ``,
        bet.DetailResult ? `📊 *Status:* ${bet.DetailResult}` : undefined,
        bet.GameDescription ? `ℹ️ *Game Info:*\n${bet.GameDescription}` : undefined,
        ``,
        `━━━━━━━━━━━━━━━━━━━━`,
      ]
        .filter(Boolean)
        .join("\n");
      
      await Promise.allSettled(
        Array.from((this as any).chatSubscriptions).map((chatId: number) =>
          (this as any).sendNotificationWithRetry(chatId, message, record, credential)
        )
      );
    };

    console.log("6. Sending test notifications...\n");
    console.log("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n");

    // Process each merged bet
    for (let i = 0; i < mergedBets.length; i++) {
      const bet = mergedBets[i];
      const record: BetRecord = {
        credentialUsername: testUsername,
        ticketNumber: bet.TicketNumber,
        bet,
        createdAt: new Date(),
      };

      // Create a mock credential (SanitizedCredential type)
      const credential = {
        username: testUsername,
        cookie: "",
        createdAt: new Date(),
        lastVerifiedAt: new Date(),
      };

      const descriptionPreview = Array.isArray(bet.DetailDescription)
        ? `${bet.DetailDescription.length} leg(s)`
        : bet.DetailDescription.substring(0, 50);
      
      console.log(`📤 Sending notification ${i + 1}/${mergedBets.length} for Ticket #${bet.TicketNumber} (${descriptionPreview}...)`);
      
      try {
        // Check if bot is available
        const bot = (angelTelegramBotService as any).bot;
        if (!bot) {
          console.log(`   ⚠️ Bot not available (token may be missing), skipping notification\n`);
          continue;
        }
        
        // Call the private broadcastNewBet method
        // Note: Game time filter is already disabled at module level for this test
        await (angelTelegramBotService as any).broadcastNewBet(record, credential);
        
        console.log(`   ✓ Notification sent successfully\n`);
      } catch (error) {
        console.error(`   ❌ Error sending notification:`, error instanceof Error ? error.message : String(error));
        console.log();
      }

      // Small delay between notifications to avoid rate limiting
      await new Promise(resolve => setTimeout(resolve, 2000));
    }

    // Restore original chat subscriptions, broadcastNewBet method, bot instance, and launched state
    (angelTelegramBotService as any).chatSubscriptions = originalChatSubscriptions;
    (angelTelegramBotService as any).broadcastNewBet = originalBroadcastNewBet;
    
    // Only restore bot instance if we replaced it (i.e., if originalBot was null)
    if (!originalBot && (angelTelegramBotService as any).bot) {
      // Clean up the temporary bot instance we created
      try {
        const tempBot = (angelTelegramBotService as any).bot;
        if (tempBot && typeof tempBot.stop === 'function') {
          await tempBot.stop();
        }
      } catch (error) {
        // Ignore errors when stopping temporary bot
      }
      (angelTelegramBotService as any).bot = originalBot;
      (angelTelegramBotService as any).launched = originalLaunched;
    }

    console.log("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
    console.log("\n✅ Test completed!");
    console.log(`   Sent ${mergedBets.length} notification(s) to chat ID: ${testChatId}`);

  } catch (error) {
    console.error("\n❌ Test failed:", error);
    process.exit(1);
  }
}

// Run the test
testAngelNotifications()
  .then(() => {
    console.log("\n✨ Test script finished");
    process.exit(0);
  })
  .catch((error) => {
    console.error("\n💥 Test script crashed:", error);
    process.exit(1);
  });

