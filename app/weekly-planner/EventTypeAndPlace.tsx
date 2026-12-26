import { EVENT_TYPE_LABELS, LOCATION_LABELS } from "@/lib/loadlens/labels";
import type { FixedEvent, LocationKind } from "@/lib/loadlens/types";
import { Options } from "../Options";

/** The two fields that say what kind of event it is and where it takes place. */
export function EventTypeAndPlace({
  category,
  location,
  onCategoryChange,
  onLocationChange,
}: {
  category: FixedEvent["category"];
  location: LocationKind;
  onCategoryChange: (category: FixedEvent["category"]) => void;
  onLocationChange: (location: LocationKind) => void;
}) {
  return (
    <>
      <label>
        Event type
        <select onChange={(event) => onCategoryChange(event.target.value as FixedEvent["category"])} value={category}>
          <Options labels={EVENT_TYPE_LABELS} />
        </select>
      </label>
      <label>
        Location
        <select onChange={(event) => onLocationChange(event.target.value as LocationKind)} value={location}>
          <Options labels={LOCATION_LABELS} />
        </select>
      </label>
    </>
  );
}
