import type { FixedEvent, LocationKind } from "@/lib/loadlens/types";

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
          <option value="class">Class</option>
          <option value="work">Work</option>
          <option value="exam">Exam</option>
          <option value="meeting">Meeting</option>
          <option value="personal">Personal</option>
          <option value="travel">Travel</option>
        </select>
      </label>
      <label>
        Location
        <select onChange={(event) => onLocationChange(event.target.value as LocationKind)} value={location}>
          <option value="campus">Campus</option>
          <option value="home">Home</option>
          <option value="off-campus">Off campus</option>
          <option value="online">Online</option>
        </select>
      </label>
    </>
  );
}
