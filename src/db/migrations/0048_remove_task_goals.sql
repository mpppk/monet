UPDATE `tasks`
SET `description` = CASE
  WHEN trim(`description`, ' ' || char(9) || char(10) || char(13)) = ''
    THEN trim(`next_action`, ' ' || char(9) || char(10) || char(13))
  ELSE rtrim(`description`, ' ' || char(9) || char(10) || char(13)) || char(10) || char(10) || 'ゴール:' || char(10) || trim(`next_action`, ' ' || char(9) || char(10) || char(13))
END
WHERE trim(`next_action`, ' ' || char(9) || char(10) || char(13)) != '';
--> statement-breakpoint
DROP TABLE `goal_runs`;
--> statement-breakpoint
ALTER TABLE `tasks` DROP COLUMN `next_action`;
