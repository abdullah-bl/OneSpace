// The contact form sends nothing from this page: there is no backend. On submit it opens the
// visitor's own email program with a message addressed to CONTACT_EMAIL, filled from the form.
// Without JavaScript the form's own mailto: action does the same.
//
// TODO: replace the placeholder below (and the matching action="mailto:…" in index.html and
// en/index.html) with the real sales address before publishing. ".invalid" never delivers.
var CONTACT_EMAIL = "TODO-sales-address@example.invalid";

(function () {
  var form = document.getElementById("contact-form");
  if (!form) return;
  form.addEventListener("submit", function (event) {
    event.preventDefault();
    if (!form.reportValidity()) return;
    var lines = [];
    var fields = form.querySelectorAll("input, select, textarea");
    for (var i = 0; i < fields.length; i++) {
      var f = fields[i];
      var label = form.querySelector('label[for="' + f.id + '"]');
      var value = (f.value || "").trim();
      if (value) lines.push((label ? label.textContent.trim() : f.name) + ": " + value);
    }
    var subject = form.getAttribute("data-subject") || "";
    window.location.href =
      "mailto:" + CONTACT_EMAIL + "?subject=" + encodeURIComponent(subject) + "&body=" + encodeURIComponent(lines.join("\n"));
  });
})();
