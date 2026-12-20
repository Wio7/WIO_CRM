-- Track the creator separately from the person who will attend.
ALTER TABLE public.appointments
  ADD COLUMN IF NOT EXISTS created_by_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS schedule_history jsonb NOT NULL DEFAULT '[]'::jsonb;

CREATE OR REPLACE FUNCTION public.track_appointment_schedule()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.created_by_user_id := CASE WHEN NEW.created_by = 'ia' THEN NULL ELSE auth.uid() END;
    NEW.schedule_history := '[]'::jsonb;
    RETURN NEW;
  END IF;

  NEW.created_by_user_id := OLD.created_by_user_id;
  NEW.created_by := OLD.created_by;
  NEW.schedule_history := OLD.schedule_history;
  IF OLD.starts_at IS DISTINCT FROM NEW.starts_at THEN
    NEW.schedule_history := OLD.schedule_history || jsonb_build_array(jsonb_build_object(
      'previous_starts_at', OLD.starts_at,
      'new_starts_at', NEW.starts_at,
      'changed_at', clock_timestamp(),
      'changed_by_user_id', auth.uid()
    ));
    NEW.reminded_60 := NULL;
    NEW.reminded_30 := NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS appointments_track_schedule ON public.appointments;
CREATE TRIGGER appointments_track_schedule
  BEFORE INSERT OR UPDATE ON public.appointments
  FOR EACH ROW EXECUTE FUNCTION public.track_appointment_schedule();
