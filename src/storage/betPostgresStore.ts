import { Pool } from "pg";
import { BetRecord, BetStore, BetStoreFilterOptions, OpenBet } from "../types/bet";

export class BetPostgresStore implements BetStore {
  private readonly pool: Pool;
  private readonly tableName: string;

  constructor(connectionString: string, tableName = "bets") {
    this.pool = new Pool({ connectionString });
    this.tableName = tableName;
  }

  async init(): Promise<void> {
    // Create table if it doesn't exist
    await this.pool.query(
      `
        CREATE TABLE IF NOT EXISTS ${this.tableName} (
          id SERIAL PRIMARY KEY,
          credential_username TEXT NOT NULL,
          ticket_number BIGINT NOT NULL,
          id_wager BIGINT NOT NULL,
          placed_date TIMESTAMPTZ NOT NULL,
          header_description TEXT NOT NULL,
          header_description_lang TEXT NOT NULL,
          risk_amount DECIMAL(10, 2) NOT NULL,
          win_amount DECIMAL(10, 2) NOT NULL,
          login_name TEXT NOT NULL,
          game_date_time JSONB NOT NULL,
          id_sport TEXT NOT NULL,
          result TEXT NOT NULL,
          detail_result TEXT NOT NULL,
          detail_description JSONB NOT NULL,
          detail_description_lang JSONB NOT NULL,
          pitcher_change BOOLEAN NOT NULL,
          short_game BOOLEAN NOT NULL,
          id_game BIGINT NOT NULL,
          rotation_numbers JSONB NOT NULL,
          time_span_before_game JSONB NOT NULL,
          game_description TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          notification_sent BOOLEAN NOT NULL DEFAULT FALSE,
          CONSTRAINT ${this.tableName}_credential_ticket_unique UNIQUE (credential_username, ticket_number)
        )
      `
    );

    // Migrate existing tables: Update schema to support merged parlay bets
    // - Change detail_description and detail_description_lang to JSONB (to store arrays)
    // - Change game_date_time to JSONB (to store arrays for parlay bets)
    // - Update unique constraint to (credential_username, ticket_number) only
    try {
      // Check if detail_description is TEXT (old schema) and needs migration
      const columnCheck = await this.pool.query(
        `
          SELECT data_type 
          FROM information_schema.columns 
          WHERE table_name = $1 
            AND column_name = 'detail_description'
        `,
        [this.tableName]
      );

      if (columnCheck.rows.length > 0 && columnCheck.rows[0].data_type === 'text') {
        // Migrate TEXT columns to JSONB
        await this.pool.query(
          `
            ALTER TABLE ${this.tableName}
            ALTER COLUMN detail_description TYPE JSONB USING 
              CASE 
                WHEN detail_description IS NULL THEN '[]'::jsonb
                ELSE to_jsonb(detail_description)
              END
          `
        );
        await this.pool.query(
          `
            ALTER TABLE ${this.tableName}
            ALTER COLUMN detail_description_lang TYPE JSONB USING 
              CASE 
                WHEN detail_description_lang IS NULL THEN '[]'::jsonb
                ELSE to_jsonb(detail_description_lang)
              END
          `
        );
        console.info(
          `[BetPostgresStore] Migrated detail_description columns to JSONB in ${this.tableName}`
        );
      }

      // Check if game_date_time is TIMESTAMPTZ (old schema) and needs migration
      const gameDateTimeCheck = await this.pool.query(
        `
          SELECT data_type 
          FROM information_schema.columns 
          WHERE table_name = $1 
            AND column_name = 'game_date_time'
        `,
        [this.tableName]
      );

      if (gameDateTimeCheck.rows.length > 0 && gameDateTimeCheck.rows[0].data_type === 'timestamp with time zone') {
        // Migrate TIMESTAMPTZ to JSONB (convert to ISO string array)
        await this.pool.query(
          `
            ALTER TABLE ${this.tableName}
            ALTER COLUMN game_date_time TYPE JSONB USING 
              CASE 
                WHEN game_date_time IS NULL THEN '[]'::jsonb
                ELSE to_jsonb(to_char(game_date_time, 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
              END
          `
        );
        console.info(
          `[BetPostgresStore] Migrated game_date_time column to JSONB in ${this.tableName}`
        );
      }

      // Add notification_sent column if it doesn't exist
      const notificationSentCheck = await this.pool.query(
        `
          SELECT column_name 
          FROM information_schema.columns 
          WHERE table_name = $1 
            AND column_name = 'notification_sent'
        `,
        [this.tableName]
      );

      if (notificationSentCheck.rows.length === 0) {
        await this.pool.query(
          `
            ALTER TABLE ${this.tableName}
            ADD COLUMN notification_sent BOOLEAN NOT NULL DEFAULT FALSE
          `
        );
        console.info(
          `[BetPostgresStore] Added notification_sent column to ${this.tableName}`
        );
      }

      // Find unique constraints and update to (credential_username, ticket_number) only
      const constraintResult = await this.pool.query(
        `
          SELECT 
            c.conname,
            array_length(c.conkey, 1) as key_count,
            array_agg(a.attname ORDER BY array_position(c.conkey, a.attnum)) as column_names
          FROM pg_constraint c
          JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
          WHERE c.conrelid = '${this.tableName}'::regclass
            AND c.contype = 'u'
          GROUP BY c.conname, c.conkey
        `
      );

      // Drop any constraint that includes detail_description
      const constraintWithDetail = constraintResult.rows.find(
        (row) => row.column_names.includes("detail_description")
      );

      if (constraintWithDetail) {
        await this.pool.query(
          `ALTER TABLE ${this.tableName} DROP CONSTRAINT IF EXISTS ${constraintWithDetail.conname}`
        );
        console.info(
          `[BetPostgresStore] Dropped old unique constraint ${constraintWithDetail.conname} from ${this.tableName}`
        );
      }

      const constraintName = `${this.tableName}_credential_ticket_unique`;
      
      // Check if correct constraint exists (credential_username, ticket_number only)
      const correctConstraint = constraintResult.rows.find(
        (row) =>
          row.conname === constraintName ||
          (row.key_count === 2 &&
           row.column_names.includes("credential_username") &&
           row.column_names.includes("ticket_number") &&
           !row.column_names.includes("detail_description"))
      );

      if (!correctConstraint) {
        // Check for duplicate rows before adding constraint
        const duplicateCheck = await this.pool.query(
          `
            SELECT credential_username, ticket_number, COUNT(*) as count
            FROM ${this.tableName}
            GROUP BY credential_username, ticket_number
            HAVING COUNT(*) > 1
            LIMIT 10
          `
        );

        if (duplicateCheck.rows.length > 0) {
          console.warn(
            `[BetPostgresStore] Found ${duplicateCheck.rows.length} duplicate(s) in ${this.tableName}, cleaning up before adding constraint...`
          );
          // Delete duplicates, keeping the most recent one
          await this.pool.query(
            `
              DELETE FROM ${this.tableName}
              WHERE id IN (
                SELECT id FROM (
                  SELECT id, ROW_NUMBER() OVER (PARTITION BY credential_username, ticket_number ORDER BY created_at DESC) as rn
                  FROM ${this.tableName}
                ) t WHERE rn > 1
              )
            `
          );
          console.info(
            `[BetPostgresStore] Cleaned up duplicates in ${this.tableName}`
          );
        }

        // Try to add the constraint - it might fail if table doesn't exist yet, which is OK
        try {
          await this.pool.query(
            `
              ALTER TABLE ${this.tableName}
              ADD CONSTRAINT ${constraintName}
              UNIQUE (credential_username, ticket_number)
            `
          );
          console.info(
            `[BetPostgresStore] Added unique constraint ${constraintName} to ${this.tableName}`
          );
        } catch (addError: any) {
          // If constraint already exists with different name, try to rename it
          if (addError.code === '42P07' || addError.code === '23505') {
            // Constraint already exists - find it and rename if needed
            const existingConstraint = constraintResult.rows.find(
              (row) =>
                row.key_count === 2 &&
                row.column_names.includes("credential_username") &&
                row.column_names.includes("ticket_number")
            );
            if (existingConstraint && existingConstraint.conname !== constraintName) {
              try {
                await this.pool.query(
                  `ALTER TABLE ${this.tableName} RENAME CONSTRAINT ${existingConstraint.conname} TO ${constraintName}`
                );
                console.info(
                  `[BetPostgresStore] Renamed constraint ${existingConstraint.conname} to ${constraintName}`
                );
              } catch (renameError) {
                // If rename fails, that's OK - constraint exists, just with different name
                console.warn(
                  `[BetPostgresStore] Could not rename constraint, but constraint exists:`,
                  renameError
                );
              }
            }
          } else {
            // Re-throw if it's not a duplicate constraint error
            throw addError;
          }
        }
      }
    } catch (error) {
      // If migration fails, log but don't fail initialization
      // The table might not exist yet or constraint might already be correct
      console.warn(
        `[BetPostgresStore] Migration check failed (this is OK if table is new):`,
        error
      );
    }
  }

  async recordBetIfNew(
    credentialUsername: string,
    bet: OpenBet
  ): Promise<BetRecord | null> {
    // Check if bet already exists by comparing ticket number AND description content
    // This ensures we detect true duplicates even if ticket numbers are reused
    const existingCheck = await this.pool.query(
      `
        SELECT credential_username, ticket_number, detail_description, created_at
        FROM ${this.tableName}
        WHERE credential_username = $1 
          AND ticket_number = $2
      `,
      [credentialUsername, bet.TicketNumber]
    );

    if (existingCheck.rows.length > 0) {
      // Bet with same ticket number exists - check if it's the same bet by comparing descriptions
      const existingBet = existingCheck.rows[0];
      const existingDescriptions = Array.isArray(existingBet.detail_description) 
        ? existingBet.detail_description 
        : [existingBet.detail_description];
      const newDescriptions = Array.isArray(bet.DetailDescription)
        ? bet.DetailDescription
        : [bet.DetailDescription];
      
      // Normalize descriptions for comparison (sort arrays)
      const existingSorted = JSON.stringify(existingDescriptions.sort());
      const newSorted = JSON.stringify(newDescriptions.sort());
      
      if (existingSorted === newSorted) {
        // Same ticket number and same descriptions = duplicate
        return null;
      }
      // Same ticket number but different descriptions = parlay bet that should have been merged
      // This shouldn't happen if mergeParlayBets is working correctly, but log a warning
      console.warn(
        `[BetPostgresStore] Found bet with same ticket number but different descriptions for ${credentialUsername} ticket ${bet.TicketNumber}. This suggests parlay merging may have failed.`
      );
    }

    const result = await this.pool.query(
      `
        INSERT INTO ${this.tableName} (
          credential_username,
          ticket_number,
          id_wager,
          placed_date,
          header_description,
          header_description_lang,
          risk_amount,
          win_amount,
          login_name,
          game_date_time,
          id_sport,
          result,
          detail_result,
          detail_description,
          detail_description_lang,
          pitcher_change,
          short_game,
          id_game,
          rotation_numbers,
          time_span_before_game,
          game_description,
          notification_sent
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22)
        ON CONFLICT ON CONSTRAINT ${this.tableName}_credential_ticket_unique
        DO UPDATE SET
          detail_description = EXCLUDED.detail_description,
          detail_description_lang = EXCLUDED.detail_description_lang,
          rotation_numbers = EXCLUDED.rotation_numbers
        WHERE ${this.tableName}.detail_description::text IS DISTINCT FROM EXCLUDED.detail_description::text
        RETURNING credential_username, ticket_number, created_at
      `,
      [
        credentialUsername,
        bet.TicketNumber,
        bet.IdWager,
        bet.PlacedDate,
        bet.HeaderDescription,
        bet.HeaderDescriptionLang,
        bet.RiskAmount,
        bet.WinAmount,
        bet.LoginName,
        // Convert GameDateTime to JSONB array (handle both string and array)
        Array.isArray(bet.GameDateTime)
          ? JSON.stringify(bet.GameDateTime)
          : JSON.stringify([bet.GameDateTime]),
        bet.IdSport,
        bet.Result,
        bet.DetailResult,
        // Convert DetailDescription to JSONB array (handle both string and array)
        Array.isArray(bet.DetailDescription)
          ? JSON.stringify(bet.DetailDescription)
          : JSON.stringify([bet.DetailDescription]),
        // Convert DetailDescriptionLang to JSONB array
        Array.isArray(bet.DetailDescriptionLang)
          ? JSON.stringify(bet.DetailDescriptionLang)
          : JSON.stringify([bet.DetailDescriptionLang]),
        bet.PitcherChange,
        bet.ShortGame,
        bet.IdGame,
        JSON.stringify(bet.RotationNumbers),
        JSON.stringify(bet.TimeSpanBeforeGame),
        bet.GameDescription,
        false, // notification_sent - defaults to false for new bets
      ]
    );

    if ((result.rowCount ?? 0) === 0) {
      return null;
    }

    const row = result.rows[0];
    if (!row) {
      return null;
    }
    
    // Fetch the full bet data to return
    const fullResult = await this.pool.query(
      `
        SELECT 
          ticket_number,
          id_wager,
          placed_date,
          header_description,
          header_description_lang,
          risk_amount,
          win_amount,
          login_name,
          game_date_time,
          id_sport,
          result,
          detail_result,
          detail_description,
          detail_description_lang,
          pitcher_change,
          short_game,
          id_game,
          rotation_numbers,
          time_span_before_game,
          game_description,
          notification_sent
        FROM ${this.tableName}
        WHERE credential_username = $1 AND ticket_number = $2
      `,
      [credentialUsername, bet.TicketNumber]
    );

    const betRow = fullResult.rows[0];
    
    // Handle DetailDescription: if it's an array, use it; if single string, convert to array
    let detailDescription: string | string[];
    if (Array.isArray(betRow.detail_description)) {
      detailDescription = betRow.detail_description.length === 1 
        ? betRow.detail_description[0] 
        : betRow.detail_description;
    } else {
      detailDescription = betRow.detail_description;
    }
    
    // Handle DetailDescriptionLang similarly
    let detailDescriptionLang: string | string[];
    if (Array.isArray(betRow.detail_description_lang)) {
      detailDescriptionLang = betRow.detail_description_lang.length === 1 
        ? betRow.detail_description_lang[0] 
        : betRow.detail_description_lang;
    } else {
      detailDescriptionLang = betRow.detail_description_lang;
    }
    
    // Handle GameDateTime: if it's an array, use it; if single string, convert to array
    let gameDateTime: string | string[];
    if (Array.isArray(betRow.game_date_time)) {
      gameDateTime = betRow.game_date_time.length === 1 
        ? betRow.game_date_time[0] 
        : betRow.game_date_time;
    } else {
      gameDateTime = betRow.game_date_time;
    }
    
    const fullBet: OpenBet = {
      TicketNumber: Number(betRow.ticket_number),
      IdWager: Number(betRow.id_wager),
      PlacedDate: betRow.placed_date,
      HeaderDescription: betRow.header_description,
      HeaderDescriptionLang: betRow.header_description_lang,
      RiskAmount: Number(betRow.risk_amount),
      WinAmount: Number(betRow.win_amount),
      LoginName: betRow.login_name,
      GameDateTime: gameDateTime,
      IdSport: betRow.id_sport,
      Result: betRow.result,
      DetailResult: betRow.detail_result,
      DetailDescription: detailDescription,
      DetailDescriptionLang: detailDescriptionLang,
      PitcherChange: betRow.pitcher_change,
      ShortGame: betRow.short_game,
      IdGame: Number(betRow.id_game),
      RotationNumbers: betRow.rotation_numbers,
      TimeSpanBeforeGame: betRow.time_span_before_game,
      GameDescription: betRow.game_description,
    };

    return {
      credentialUsername: row.credential_username,
      ticketNumber: Number(row.ticket_number),
      bet: fullBet,
      createdAt: new Date(row.created_at),
      notificationSent: betRow.notification_sent === true,
    };
  }

  async deleteByCredential(credentialUsername: string): Promise<void> {
    await this.pool.query(
      `DELETE FROM ${this.tableName} WHERE credential_username = $1`,
      [credentialUsername]
    );
  }

  async deleteBet(credentialUsername: string, ticketNumber: number): Promise<boolean> {
    const result = await this.pool.query(
      `DELETE FROM ${this.tableName} WHERE credential_username = $1 AND ticket_number = $2`,
      [credentialUsername, ticketNumber]
    );
    return (result.rowCount ?? 0) > 0;
  }

  async getAllBets(filter?: BetStoreFilterOptions): Promise<BetRecord[]> {
    const conditions: string[] = [];
    const params: unknown[] = [];
    let paramIndex = 1;

    if (filter?.endDateBefore) {
      // Extract dates from JSONB (handles both scalar string and array)
      // Normalize to array first, then extract minimum date
      conditions.push(`
        (SELECT MIN(value::timestamptz)
         FROM jsonb_array_elements_text(
           CASE 
             WHEN jsonb_typeof(game_date_time) = 'array' 
             THEN game_date_time 
             ELSE jsonb_build_array(game_date_time)
           END
         ) AS value) < $${paramIndex}
      `);
      params.push(filter.endDateBefore);
      paramIndex++;
    }
    if (filter?.endDateAfter) {
      // Extract dates from JSONB (handles both scalar string and array)
      // Normalize to array first, then extract maximum date
      conditions.push(`
        (SELECT MAX(value::timestamptz)
         FROM jsonb_array_elements_text(
           CASE 
             WHEN jsonb_typeof(game_date_time) = 'array' 
             THEN game_date_time 
             ELSE jsonb_build_array(game_date_time)
           END
         ) AS value) > $${paramIndex}
      `);
      params.push(filter.endDateAfter);
      paramIndex++;
    }
    if (filter?.createdAtBefore) {
      conditions.push(`created_at < $${paramIndex}`);
      params.push(filter.createdAtBefore);
      paramIndex++;
    }
    if (filter?.createdAtAfter) {
      conditions.push(`created_at > $${paramIndex}`);
      params.push(filter.createdAtAfter);
      paramIndex++;
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

    const result = await this.pool.query(
      `
        SELECT 
          credential_username,
          ticket_number,
          id_wager,
          placed_date,
          header_description,
          header_description_lang,
          risk_amount,
          win_amount,
          login_name,
          game_date_time,
          id_sport,
          result,
          detail_result,
          detail_description,
          detail_description_lang,
          pitcher_change,
          short_game,
          id_game,
          rotation_numbers,
          time_span_before_game,
          game_description,
          created_at,
          notification_sent
        FROM ${this.tableName}
        ${whereClause}
        ORDER BY created_at DESC
      `,
      params
    );

    return result.rows.map((row) => {
      // Handle DetailDescription: convert JSONB array to string or string[]
      let detailDescription: string | string[];
      if (Array.isArray(row.detail_description)) {
        detailDescription = row.detail_description.length === 1 
          ? row.detail_description[0] 
          : row.detail_description;
      } else {
        detailDescription = row.detail_description;
      }
      
      // Handle DetailDescriptionLang similarly
      let detailDescriptionLang: string | string[];
      if (Array.isArray(row.detail_description_lang)) {
        detailDescriptionLang = row.detail_description_lang.length === 1 
          ? row.detail_description_lang[0] 
          : row.detail_description_lang;
      } else {
        detailDescriptionLang = row.detail_description_lang;
      }
      
      // Handle GameDateTime: convert JSONB array to string or string[]
      let gameDateTime: string | string[];
      if (Array.isArray(row.game_date_time)) {
        gameDateTime = row.game_date_time.length === 1 
          ? row.game_date_time[0] 
          : row.game_date_time;
      } else {
        gameDateTime = row.game_date_time;
      }
      
      const bet: OpenBet = {
        TicketNumber: Number(row.ticket_number),
        IdWager: Number(row.id_wager),
        PlacedDate: row.placed_date,
        HeaderDescription: row.header_description,
        HeaderDescriptionLang: row.header_description_lang,
        RiskAmount: Number(row.risk_amount),
        WinAmount: Number(row.win_amount),
        LoginName: row.login_name,
        GameDateTime: gameDateTime,
        IdSport: row.id_sport,
        Result: row.result,
        DetailResult: row.detail_result,
        DetailDescription: detailDescription,
        DetailDescriptionLang: detailDescriptionLang,
        PitcherChange: row.pitcher_change,
        ShortGame: row.short_game,
        IdGame: Number(row.id_game),
        RotationNumbers: row.rotation_numbers,
        TimeSpanBeforeGame: row.time_span_before_game,
        GameDescription: row.game_description,
      };

      return {
        credentialUsername: row.credential_username,
        ticketNumber: Number(row.ticket_number),
        bet,
        createdAt: new Date(row.created_at),
        notificationSent: row.notification_sent === true,
      };
    });
  }

  async markNotificationSent(
    credentialUsername: string,
    ticketNumber: number
  ): Promise<void> {
    await this.pool.query(
      `
        UPDATE ${this.tableName}
        SET notification_sent = TRUE
        WHERE credential_username = $1 AND ticket_number = $2
      `,
      [credentialUsername, ticketNumber]
    );
  }

  async getUnsentBets(credentialUsername?: string): Promise<BetRecord[]> {
    let whereClause = "WHERE notification_sent = FALSE";
    const params: any[] = [];

    if (credentialUsername) {
      whereClause += " AND credential_username = $1";
      params.push(credentialUsername);
    }

    const result = await this.pool.query(
      `
        SELECT 
          credential_username,
          ticket_number,
          id_wager,
          placed_date,
          header_description,
          header_description_lang,
          risk_amount,
          win_amount,
          login_name,
          game_date_time,
          id_sport,
          result,
          detail_result,
          detail_description,
          detail_description_lang,
          pitcher_change,
          short_game,
          id_game,
          rotation_numbers,
          time_span_before_game,
          game_description,
          created_at,
          notification_sent
        FROM ${this.tableName}
        ${whereClause}
        ORDER BY created_at ASC
      `,
      params
    );

    return result.rows.map((row) => {
      // Handle DetailDescription: convert JSONB array to string or string[]
      let detailDescription: string | string[];
      if (Array.isArray(row.detail_description)) {
        detailDescription = row.detail_description.length === 1 
          ? row.detail_description[0] 
          : row.detail_description;
      } else {
        detailDescription = row.detail_description;
      }
      
      // Handle DetailDescriptionLang similarly
      let detailDescriptionLang: string | string[];
      if (Array.isArray(row.detail_description_lang)) {
        detailDescriptionLang = row.detail_description_lang.length === 1 
          ? row.detail_description_lang[0] 
          : row.detail_description_lang;
      } else {
        detailDescriptionLang = row.detail_description_lang;
      }
      
      // Handle GameDateTime: convert JSONB array to string or string[]
      let gameDateTime: string | string[];
      if (Array.isArray(row.game_date_time)) {
        gameDateTime = row.game_date_time.length === 1 
          ? row.game_date_time[0] 
          : row.game_date_time;
      } else {
        gameDateTime = row.game_date_time;
      }
      
      const bet: OpenBet = {
        TicketNumber: Number(row.ticket_number),
        IdWager: Number(row.id_wager),
        PlacedDate: row.placed_date,
        HeaderDescription: row.header_description,
        HeaderDescriptionLang: row.header_description_lang,
        RiskAmount: Number(row.risk_amount),
        WinAmount: Number(row.win_amount),
        LoginName: row.login_name,
        GameDateTime: gameDateTime,
        IdSport: row.id_sport,
        Result: row.result,
        DetailResult: row.detail_result,
        DetailDescription: detailDescription,
        DetailDescriptionLang: detailDescriptionLang,
        PitcherChange: row.pitcher_change,
        ShortGame: row.short_game,
        IdGame: Number(row.id_game),
        RotationNumbers: row.rotation_numbers,
        TimeSpanBeforeGame: row.time_span_before_game,
        GameDescription: row.game_description,
      };

      return {
        credentialUsername: row.credential_username,
        ticketNumber: Number(row.ticket_number),
        bet,
        createdAt: new Date(row.created_at),
        notificationSent: row.notification_sent === true,
      };
    });
  }

  async isNotificationSent(
    credentialUsername: string,
    ticketNumber: number
  ): Promise<boolean> {
    const result = await this.pool.query(
      `
        SELECT notification_sent
        FROM ${this.tableName}
        WHERE credential_username = $1 AND ticket_number = $2
      `,
      [credentialUsername, ticketNumber]
    );

    if (result.rows.length === 0) {
      return false;
    }

    return result.rows[0].notification_sent === true;
  }
}

